import { createHash } from "node:crypto";
import type { FeishuProductRecord } from "../feishu/types.js";
import fs from "node:fs";
import path from "node:path";
import { validateFeishuProductPayload } from "../feishu/cache-contract.js";
import { atomicWriteFile } from "../utils/atomic-file.js";
import { buildAutoListingBusinessRuleFingerprint } from "./business-rule-fingerprint.js";
import { buildFeishuBatchFingerprint } from "./feishu-batch-rules.js";
import { loadFeishuProductRecords } from "./feishu-products.js";
import { planListingTargets } from "./listing-source-preflight.js";
import { archiveObsoleteRuntimeArtifacts, ListingBatchTransitionBlocked } from "./runtime-artifact-lifecycle.js";

export const LOCKED_FEISHU_CACHE_NAME = "locked-feishu-products.json";

export function resolveLockedFeishuCache(input: {
  runtimeDir: string;
  canonicalFile: string;
  resume: boolean;
}): string {
  const snapshot = path.join(input.runtimeDir, LOCKED_FEISHU_CACHE_NAME);
  if (input.resume) {
    if (!fs.existsSync(snapshot)) {
      throw new Error("Resume requires the original locked Feishu snapshot. Preserve the existing run for reconciliation.");
    }
  } else {
    if (fs.existsSync(snapshot)) {
      throw new Error("This runtime already owns a locked Feishu snapshot. Resume the existing run.");
    }
    const data = fs.readFileSync(input.canonicalFile);
    validateFeishuProductPayload(JSON.parse(data.toString("utf8")));
    atomicWriteFile(snapshot, data);
  }
  return snapshot;
}

export function feishuListingContentDigest(records: FeishuProductRecord[]): string {
  const content = records.map(({ rawFields, whiteBackgroundImages, detailExpansionImages, qualificationImages, ...fields }) => ({
    ...fields,
    images: [whiteBackgroundImages, detailExpansionImages, qualificationImages].map((items) =>
      items.map(({ identityDigest, name, size, localFile }) => ({ identityDigest, name, size, localFile })))
  }));
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

export function promoteFeishuListingCandidate(input: {
  rootDir: string;
  canonicalFile: string;
  candidateFile: string;
  keepCurrentBatch?: boolean;
  keepCompletedSource?: boolean;
}): void {
  const candidate = loadFeishuProductRecords(input.candidateFile);
  if (!candidate.length) throw new Error("飞书预检失败：没有可处理的商品记录。");
  let current: FeishuProductRecord[] = [];
  try {
    current = loadFeishuProductRecords(input.canonicalFile);
  } catch {
    // An old cache may use a legacy schema. Keep its bytes for recovery before replacing it.
  }
  const fingerprint = buildFeishuBatchFingerprint(candidate);
  const sameBatch = current.length > 0 && buildFeishuBatchFingerprint(current) === fingerprint;
  if (input.keepCurrentBatch && !sameBatch) return;
  const changedCopy = sameBatch && !input.keepCompletedSource &&
    feishuListingContentDigest(current) !== feishuListingContentDigest(candidate);
  if (!sameBatch || changedCopy) {
    for (const record of candidate) {
      try {
        planListingTargets(record);
      } catch (error) {
        throw new Error(`飞书商品 ${record.recordId} 付费前校验失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  const archiveRoot = path.resolve(input.rootDir, "data/auto-listing/recovery-archives");
  let archived: string[];
  try {
    archived = archiveObsoleteRuntimeArtifacts({
      runsDir: path.resolve(input.rootDir, "data/auto-listing/runs"),
      archiveRoot,
      ledgerRoot: path.resolve(input.rootDir, "data/auto-listing/paid-image-submissions"),
      currentBatchFingerprint: fingerprint,
      currentBusinessRuleFingerprint: buildAutoListingBusinessRuleFingerprint(),
      replaceCurrentSource: changedCopy
    });
  } catch (error) {
    if (!changedCopy || !(error instanceof ListingBatchTransitionBlocked)) throw error;
    console.log("飞书已读取。当前批次有付费或发布证据，续跑使用原锁定数据。");
    return;
  }
  if (!sameBatch || changedCopy) {
    if (fs.existsSync(input.canonicalFile)) {
      const previous = fs.readFileSync(input.canonicalFile);
      fs.mkdirSync(archiveRoot, { recursive: true });
      const backupDir = fs.mkdtempSync(path.join(archiveRoot, "feishu-cache-"));
      atomicWriteFile(path.join(backupDir, "products.json"), previous);
    }
    atomicWriteFile(input.canonicalFile, fs.readFileSync(input.candidateFile));
  }
  if (archived.length) console.log(`Archived ${archived.length} obsolete listing run(s).`);
}
