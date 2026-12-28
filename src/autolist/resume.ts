import { resolveFeishuImagePromptArtifact } from "./feishu-image-prompt-artifact.js";
import fs from "node:fs";
import path from "node:path";
import { sanitizeFileName } from "../utils/path-names.js";
import { loadFeishuProductRuntimeRecord } from "./feishu-products.js";
import type { FeishuSourceCorrection } from "./feishu-source-correction-rules.js";
import type { FeishuProductRecord } from "../feishu/types.js";
import type { AutoListingRunState, ScenePlanArtifact, SellingPointArtifact, ShopDistributionArtifact } from "./types.js";

function readShopFolders(shopRootDir: string): string[] {
  return fs
    .readdirSync(shopRootDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(shopRootDir, entry.name))
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b), "zh-CN"));
}

function trailingNumber(filePath: string): number | null {
  const match = path.basename(filePath).match(/(\d+)(?!.*\d)/);
  return match ? Number(match[1]) : null;
}

function selectExpectedProductFolders(options: {
  productFolders: string[];
  shopFolders: string[];
  expectedCount?: number;
}): string[] {
  if (!options.expectedCount || options.productFolders.length <= options.expectedCount) {
    return options.productFolders;
  }

  const perShopCount = Math.ceil(options.expectedCount / Math.max(1, options.shopFolders.length));
  const selected: string[] = [];
  for (let index = 1; index <= options.expectedCount; index += 1) {
    const candidates = options.productFolders.filter((folder) => trailingNumber(folder) === index);
    if (!candidates.length) {
      return options.productFolders;
    }
    const expectedShopFolder = options.shopFolders[Math.min(options.shopFolders.length - 1, Math.floor((index - 1) / perShopCount))];
    const preferred =
      candidates.find((folder) => path.dirname(folder) === expectedShopFolder) ||
      candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    selected.push(preferred);
  }

  return selected;
}

// Resume recreates the task list, so check both durable copies before replacing it.
export function assertResumeFeishuRecordId(options: {
  stateFile: string;
  resultFile: string;
  taskId: string;
  sourceImagePath: string;
  expectedRecordId: string;
}): void {
  const source = path.resolve(options.sourceImagePath);
  for (const file of [options.stateFile, options.resultFile]) {
    if (!fs.existsSync(file)) continue;
    const checkpoint = JSON.parse(fs.readFileSync(file, "utf8")) as Pick<AutoListingRunState, "tasks">;
    for (const task of checkpoint.tasks || []) {
      const recordId = task.feishuProductRecord?.recordId;
      const matches = task.taskId === options.taskId.trim() || (task.sourceImagePath && path.resolve(task.sourceImagePath) === source);
      if (matches && recordId !== undefined && recordId !== options.expectedRecordId) {
        throw new Error("Resume Feishu record ID mismatch with the locked source image.");
      }
    }
  }
}

export function recoverArtifactsFromWordFiles(options: {
  runtimeDir: string;
  taskId: string;
  feishuProductDataFile?: string;
  sourceImagePath?: string;
  lockedBatchFingerprint?: string;
  expectedRecordId?: string;
  sourceCorrection?: FeishuSourceCorrection;
}): {
  sellingPointArtifact: SellingPointArtifact;
  scenePlanArtifact: ScenePlanArtifact;
  feishuProductRecord?: FeishuProductRecord;
} {
  if (!options.feishuProductDataFile || !options.sourceImagePath || !options.lockedBatchFingerprint) {
    throw new Error("Prompt resume requires the locked Feishu product cache, image, and batch.");
  }
  const { record, sellingPointArtifact } = loadFeishuProductRuntimeRecord({
    ...options,
    productDataFile: options.feishuProductDataFile,
    sourceImagePath: options.sourceImagePath
  });
  const scenePlanArtifact = resolveFeishuImagePromptArtifact({
    runtimeDir: options.runtimeDir,
    taskId: options.taskId,
    batchFingerprint: options.lockedBatchFingerprint,
    record,
    create: false
  });
  return { sellingPointArtifact, scenePlanArtifact, feishuProductRecord: record };
}

export function recoverDistributedFoldersFromShopRoot(options: {
  shopRootDir: string;
  requireWorkbook?: boolean;
  expectedCount?: number;
  productNameCandidates?: string[];
  expectedProductFolderNames?: string[];
}): {
  generatedProductFolders: string[];
  shopDistributionArtifact: ShopDistributionArtifact;
} {
  if (!fs.existsSync(options.shopRootDir)) {
    throw new Error(`Shop root directory did not exist: ${options.shopRootDir}`);
  }

  const shopFolders = readShopFolders(options.shopRootDir);
  const productNameCandidates = Array.from(
    new Set((options.productNameCandidates || []).map((item) => sanitizeFileName(item)).filter(Boolean))
  );
  const expectedProductFolderNames = new Set(
    (options.expectedProductFolderNames || []).map((item) => sanitizeFileName(item)).filter(Boolean)
  );
  if (expectedProductFolderNames.size === 0) {
    throw new Error("Resume requires an exact product-folder allowlist; refusing to scan shared shop folders by product name.");
  }
  const distributedFolders = shopFolders
    .flatMap((shopFolder) =>
      fs
        .readdirSync(shopFolder, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(shopFolder, entry.name))
    )
    .filter((productFolder) => {
      if (!expectedProductFolderNames.has(path.basename(productFolder))) {
        return false;
      }
      if (options.requireWorkbook === false) {
        return true;
      }
      try {
        return fs.readdirSync(productFolder).some((name) => name.toLowerCase().endsWith(".xlsx"));
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.localeCompare(b, "zh-CN"));
  const selectedFolders = selectExpectedProductFolders({
    productFolders: distributedFolders,
    shopFolders,
    expectedCount: options.expectedCount
  });

  if (!selectedFolders.length) {
    const productFilter = productNameCandidates.length ? ` matching ${productNameCandidates.join(" / ")}` : "";
    throw new Error(`No distributed product folders${productFilter} with workbook files were found in ${options.shopRootDir}.`);
  }

  return {
    generatedProductFolders: selectedFolders,
    shopDistributionArtifact: {
      distributedFolders: selectedFolders,
      simulated: false
    }
  };
}
