import type { FeishuBitableRecord } from "../feishu/client.js";

export const STANDARD_PRODUCT_STATUS_FIELD = "标品上线状态";
export const ONLINE_STANDARD_PRODUCT_STATUS = "已上线";
export const STANDARD_PRODUCT_STATUSES = [ONLINE_STANDARD_PRODUCT_STATUS, "未上线", "审核不通过"] as const;
export type StandardProductStatus = typeof STANDARD_PRODUCT_STATUSES[number];
export const CORE_PRODUCT_FIELD_NAMES = ["白底图", "主图主标题", "主图副标题", "主图卖点", "标题关键词"] as const;

export interface StandardProductPlatformStatusRow { exactBrand: boolean; exactSpu: boolean; rowText: string; publishActionable: boolean; }
export interface CategoryProductTarget { tableName: string; listingRecord: FeishuBitableRecord; listingRecords: FeishuBitableRecord[]; sourceRecord?: FeishuBitableRecord; operation: "create" | "update"; }
export interface LinkModificationTarget { listingRecord: FeishuBitableRecord; listingRecords: FeishuBitableRecord[]; linkRecord?: FeishuBitableRecord; operation: "create" | "update"; }

export function extractFeishuCellText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value).trim();
  if (!Array.isArray(value)) return "";
  return value.map((item) => {
    if (typeof item === "string" || typeof item === "number") return String(item);
    if (item && typeof item === "object" && typeof (item as Record<string, unknown>).text === "string") return String((item as Record<string, unknown>).text);
    return "";
  }).join("").trim();
}

function isEmptyListingRecord(record: FeishuBitableRecord): boolean {
  return !["用户认知名", "产品类目", "SPU", STANDARD_PRODUCT_STATUS_FIELD].some((name) => extractFeishuCellText(record.fields[name]));
}

export function categorySourceTableName(category: string): string {
  const normalized = category.trim();
  if (normalized === "医疗器械") return "医疗器械类目产品表";
  if (normalized === "非处方药") return "非处方药类目产品表";
  if (normalized === "保健食品" || normalized === "蓝帽保健食品") return "蓝帽保健食品产品表";
  throw new Error(`Unsupported 产品类目 for consolidation: ${category || "[empty]"}.`);
}

function productIdentity(record: FeishuBitableRecord): string {
  return `${extractFeishuCellText(record.fields["用户认知名"])}\u001f${extractFeishuCellText(record.fields["SPU"])}`;
}

function assertValidListings(records: FeishuBitableRecord[]): FeishuBitableRecord[] {
  const nonEmpty = records.filter((record) => !isEmptyListingRecord(record));
  const allowed = new Set<string>(STANDARD_PRODUCT_STATUSES);
  for (const record of nonEmpty) {
    const missing = ["用户认知名", "产品类目", "SPU"].filter((name) => !extractFeishuCellText(record.fields[name]));
    if (missing.length) throw new Error(`Selection listing record ${record.recordId} is missing consolidation identity fields: ${missing.join(", ")}.`);
    const status = extractFeishuCellText(record.fields[STANDARD_PRODUCT_STATUS_FIELD]);
    if (!allowed.has(status)) throw new Error(`Selection listing record ${record.recordId} has unsupported 标品上线状态: ${status || "[empty]"}.`);
  }
  return nonEmpty;
}

export function selectStandardProductStatusRefreshTargets(records: FeishuBitableRecord[]): FeishuBitableRecord[] {
  return records.filter((record) => {
    if (isEmptyListingRecord(record)) return false;
    const status = extractFeishuCellText(record.fields[STANDARD_PRODUCT_STATUS_FIELD]);
    return status === "未上线" || status === "审核不通过";
  });
}

export function resolveRefreshedStandardProductStatus(rows: StandardProductPlatformStatusRow[]): StandardProductStatus {
  const exactRows = rows.filter((row) => row.exactBrand && row.exactSpu);
  if (!exactRows.length) return "未上线";
  if (exactRows.some((row) => row.publishActionable || /(?:^|\s)已上线(?:\s|$)|发布商品/u.test(row.rowText))) return "已上线";
  if (exactRows.some((row) => /审核不通过|审核驳回|已驳回|不予通过/u.test(row.rowText))) return "审核不通过";
  if (exactRows.every((row) => /审核中|待审核|未上线|待发布|申请中/u.test(row.rowText))) return "未上线";
  throw new Error(`无法判定标品状态：${exactRows.map((row) => row.rowText.replace(/\s+/g, " ").trim()).join(" | ").slice(0, 800)}`);
}

export function buildCategoryProductConsolidationPlan(input: {
  listingRecords: FeishuBitableRecord[];
  recordsByTableName: ReadonlyMap<string, FeishuBitableRecord[]>;
}): { nonEmptyListingCount: number; onlineListingCount: number; ignoredEmptyListingCount: number; targets: CategoryProductTarget[] } {
  const nonEmpty = assertValidListings(input.listingRecords);
  const online = nonEmpty.filter((record) => extractFeishuCellText(record.fields[STANDARD_PRODUCT_STATUS_FIELD]) === ONLINE_STANDARD_PRODUCT_STATUS);
  const indexes = new Map<string, Map<string, FeishuBitableRecord[]>>();
  for (const [tableName, records] of input.recordsByTableName) {
    const index = new Map<string, FeishuBitableRecord[]>();
    for (const record of records) index.set(productIdentity(record), [...(index.get(productIdentity(record)) || []), record]);
    indexes.set(tableName, index);
  }
  const groupedOnline = new Map<string, { tableName: string; listingRecords: FeishuBitableRecord[] }>();
  for (const listingRecord of online) {
    const tableName = categorySourceTableName(extractFeishuCellText(listingRecord.fields["产品类目"]));
    const key = `${tableName}\u001e${productIdentity(listingRecord)}`;
    const group = groupedOnline.get(key) || { tableName, listingRecords: [] };
    group.listingRecords.push(listingRecord);
    groupedOnline.set(key, group);
  }
  const targets = [...groupedOnline.values()].map(({ tableName, listingRecords }) => {
    const listingRecord = listingRecords[0];
    const matches = indexes.get(tableName)?.get(productIdentity(listingRecord)) || [];
    if (matches.length > 1) {
      throw new Error(
        `${tableName} contains duplicate exact 用户认知名 + SPU rows for ` +
        `${extractFeishuCellText(listingRecord.fields["用户认知名"])} / ${extractFeishuCellText(listingRecord.fields["SPU"])}.`
      );
    }
    return { tableName, listingRecord, listingRecords, sourceRecord: matches[0], operation: matches[0] ? "update" as const : "create" as const };
  });
  return { nonEmptyListingCount: nonEmpty.length, onlineListingCount: online.length, ignoredEmptyListingCount: input.listingRecords.length - nonEmpty.length, targets };
}

function splitValues(value: unknown): string[] {
  return extractFeishuCellText(value).split(/[，,、;；|\n]+/u).map((item) => item.trim()).filter(Boolean);
}

function unionText(existing: unknown, incoming: unknown, delimiter: string): string {
  const result: string[] = [];
  for (const item of [...splitValues(existing), ...splitValues(incoming)]) if (!result.includes(item)) result.push(item);
  return result.join(delimiter);
}

function unionAttachments(existing: unknown, incoming: unknown): Array<{ file_token: string }> {
  const result: Array<{ file_token: string }> = [];
  for (const value of [existing, incoming]) {
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      const token = item && typeof item === "object" ? String((item as Record<string, unknown>).file_token || "").trim() : "";
      if (token && !result.some((entry) => entry.file_token === token)) result.push({ file_token: token });
    }
  }
  return result;
}

export function mergeCoreProductFieldsAdditively(existing: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
  return {
    白底图: unionAttachments(existing["白底图"], incoming["白底图"]),
    主图主标题: unionText(existing["主图主标题"], incoming["主图主标题"], "\n"),
    主图副标题: unionText(existing["主图副标题"], incoming["主图副标题"], "\n"),
    主图卖点: unionText(existing["主图卖点"], incoming["主图卖点"], "\n"),
    标题关键词: unionText(existing["标题关键词"], incoming["标题关键词"], "，")
  };
}

export function mergeTitleKeywords(existing: unknown, incoming: unknown): string {
  return unionText(existing, incoming, "，");
}

export function buildLinkModificationPlan(input: {
  listingRecords: FeishuBitableRecord[];
  linkRecords: FeishuBitableRecord[];
}): { targets: LinkModificationTarget[] } {
  const online = assertValidListings(input.listingRecords).filter((record) => extractFeishuCellText(record.fields[STANDARD_PRODUCT_STATUS_FIELD]) === ONLINE_STANDARD_PRODUCT_STATUS);
  const byExactTitle = new Map<string, FeishuBitableRecord[]>();
  for (const record of input.linkRecords) {
    const title = extractFeishuCellText(record.fields["导购短标题"]);
    if (title) byExactTitle.set(title, [...(byExactTitle.get(title) || []), record]);
  }
  const onlineByExactTitle = new Map<string, FeishuBitableRecord[]>();
  for (const listingRecord of online) {
    const title = extractFeishuCellText(listingRecord.fields["导购短标题"]);
    if (!title) throw new Error(`Online selection ${listingRecord.recordId} is missing 导购短标题.`);
    onlineByExactTitle.set(title, [...(onlineByExactTitle.get(title) || []), listingRecord]);
  }
  const targets = [...onlineByExactTitle.entries()].map(([title, listingRecords]) => {
    const matches = byExactTitle.get(title) || [];
    if (matches.length > 1) throw new Error(`抖店链接修改 contains duplicate exact 导购短标题: ${title}.`);
    return { listingRecord: listingRecords[0], listingRecords, linkRecord: matches[0], operation: matches[0] ? "update" as const : "create" as const };
  });
  return { targets };
}
