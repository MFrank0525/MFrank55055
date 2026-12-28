import fs from "node:fs";
import path from "node:path";
import { verifyPublishedProductInDoudianList } from "../business/publish-from-spu/product-list-verification-action.js";
import type { FeishuProductRecord } from "../feishu/types.js";
import { completedProductEvidenceRoot, loadCompletedProductEvidenceForBatch } from "./completion-evidence.js";
import { planListingTargets } from "./listing-source-preflight.js";
import { shopCodeFromFolder } from "./product-category.js";
import { loadPublishManifest } from "./publish-manifest.js";
import { readExternalProductConflict } from "./external-product-resolution.js";
import { confirmsProductListIsEmpty } from "../business/publish-from-spu/publish-rules.js";

function sameProduct(left: FeishuProductRecord, right: FeishuProductRecord): boolean {
  if (left.recordId === right.recordId) return true;
  const fields = ["spu", "brand", "genericName", "productCategory"] as const;
  return fields.every((key) => Boolean(left[key]) && left[key] === right[key]);
}

export async function assertNewListingTargetsAvailable(input: {
  runtimeDir: string;
  runtimeRootDir: string;
  shopRootDir: string;
  taskId: string;
  record: FeishuProductRecord;
  assertNotPaused: () => void;
  onProgress?: (message: string) => void;
  verify?: typeof verifyPublishedProductInDoudianList;
}): Promise<void> {
  const targets = planListingTargets(input.record);
  const evidenceRoot = completedProductEvidenceRoot(input.runtimeRootDir);
  const shopCodes = new Set(targets.map((target) => target.shopCode));
  if (fs.existsSync(evidenceRoot)) {
    for (const batch of fs.readdirSync(evidenceRoot, { withFileTypes: true })) {
      if (!batch.isDirectory()) continue;
      const historical = loadCompletedProductEvidenceForBatch(evidenceRoot, decodeURIComponent(batch.name));
      for (const evidence of historical) {
        const record = evidence.task.feishuProductRecord;
        if (!record || !sameProduct(input.record, record)) continue;
        const existing = evidence.manifestEntries.find((entry) =>
          entry.status === "published" && shopCodes.has(entry.targetIdentity.shopCode));
        if (existing) {
          throw new Error(`existing_listing_conflict: 店铺 ${existing.targetIdentity.shopCode} 有该商品的项目发布记录，已暂停新建。`);
        }
      }
    }
  }
  const conflict = readExternalProductConflict();
  if (conflict?.recordId === input.record.recordId && shopCodes.has(conflict.shopCode)) {
    throw new Error(`existing_listing_conflict: 店铺 ${conflict.shopCode} 有该商品的外部商品核对记录，已暂停新建。`);
  }

  const manifest = loadPublishManifest(input.runtimeDir);
  const sameRunPublish = manifest.entries.some((entry) =>
    entry.targetIdentity.recordId === input.record.recordId && entry.targetIdentity.taskId === input.taskId);
  if (sameRunPublish) throw new Error("existing_listing_conflict: 当前任务已有发布断点，请按原断点核实后续跑。");

  const shops = fs.readdirSync(input.shopRootDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  for (const target of targets) {
    input.assertNotPaused();
    const matches = shops.filter((entry) => shopCodeFromFolder(entry.name) === target.shopCode);
    if (matches.length !== 1) throw new Error(`店铺 ${target.shopCode} 查重目录无法唯一确认。`);
    input.onProgress?.(`付费前查重：店铺 ${target.shopCode}，目标 ${target.slot}/${targets.length}。`);
    const result = await (input.verify || verifyPublishedProductInDoudianList)({
      runtimeDir: path.join(input.runtimeDir, "tasks", input.taskId, "listing-duplicate-preflight", String(target.slot)),
      shopFolder: path.join(input.shopRootDir, matches[0].name),
      title: target.title
    });
    if (!confirmsProductListIsEmpty(result)) {
      throw new Error(`existing_listing_conflict: 店铺 ${target.shopCode} 的第 ${target.slot} 个目标已有商品或待核对结果，已暂停新建。`);
    }
  }
}
