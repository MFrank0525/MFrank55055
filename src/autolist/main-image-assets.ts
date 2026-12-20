import { assertOriginalFailedPrompts, planFailedImageProbe } from "./listing-paid-recovery-rules.js";
import { parseSelectedMainImageCopy } from "./selling-point-rules.js";
import fs from "node:fs";
import path from "node:path";
import { sanitizeFileName } from "../utils/path-names.js";
import { readImageDimensions } from "../utils/image-dimensions.js";
import { readSimpleWordDocument } from "./docx-lite.js";
import {
  createPaidImageSubmitCircuit,
  resolveMissingFixedImageIndexes,
  resolvePaidImageLedgerFailureDisposition,
  resolveVideosBase64SubmitConcurrency
} from "./image-generation-rules.js";
import { applyLocalWatermark } from "./local-watermark.js";
import { ensureMainImageFrameApplied, prepareMainImageFrameLayoutReference } from "./main-image-frame-action.js";
import {
  DEFAULT_MAIN_IMAGE_FRAME_FILE,
  MAIN_IMAGE_FRAME_SAFE_ZONE_PROMPT_CONTRACT,
  shouldApplyDefaultMainImageFrame
} from "./main-image-frame-rules.js";
import { buildMainImageProductionPrompt } from "./main-image-visual-direction-rules.js";
import { scorePoster, weights, POSTER_RUBRIC } from "./poster-score-rules.js";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { diversityBySlot, inspectMainImageSetVisualQuality } from "./main-image-visual-quality-action.js";
import { isMainImageSceneAdherenceAccepted } from "./main-image-scene-adherence-rules.js";
import { inspectMainImageSceneAdherence } from "./main-image-scene-adherence-action.js";
import { ensureSquareMainImageFile } from "./main-image-square-action.js";
import {
  archiveRejectedMainImageCollage,
  assertMainImageIsSinglePoster,
  isMainImageCollageRejectionReason,
  MAIN_IMAGE_COLLAGE_REJECTION_CODE,
  MAIN_IMAGE_SINGLE_POSTER_PROMPT_CONTRACT
} from "./main-image-collage-action.js";
import { library } from "./scene-learning.js";
import { captureImages } from "./scene-capture-action.js";
import { recordSceneImages } from "./scene-feedback-action.js";
import { digestMainImagePromptSource, assertPromptWordRevisionMatches } from "./main-image-prompt-revision-rules.js";
import { evaluateMainImageSquareRule } from "./main-image-shape-rules.js";
import { isFullyDecodableImageFile } from "../utils/image-integrity.js";
import {
  invalidateCompletedPaidImageSlot,
  paidImageProductLedgerDir,
  readPaidImageSlotRecord,
  sha256File,
  sha256Text,
  summarizePaidImageProductLedger
} from "./paid-image-submission-ledger.js";
import { reconcileStrictProviderLogOutcome } from "./paid-image-provider-log-reconciliation-action.js";
import { recoverOrphanedPaidImageReservations } from "./paid-image-task-recovery-action.js";
import { resolveMainImageShopAssignments, shopCodeFromFolder } from "./product-category.js";
import type { ImageGenerationProvider, MainImageArtifact, MainImageCountStrategy, MainImageGeneratedFile } from "./types.js";
import { requireOpenAiCompatibleImageProvider } from "./image-generation-provider.js";

export * from "./main-image-provider-action.js";
import {
  ensureTaskDir,
  writePromptSummary,
  listImageFiles,
  listImageFilesRecursive,
  filterShopFoldersByCodes,
  resolveShopFolders,
  shopFolderByCode,
  generateWithOpenAiCompatibleProvider,
  inferBrandedGenericName,
  readOpenAiCompatibleImageConfig,
  createConcurrencyGate,
  buildImageEditPromptFromWord,
  summarizeVideosBase64PaidResumePlan,
  formatSlotList,
  settleConcurrentWork,
  normalizeImageGenerationError
} from "./main-image-provider-action.js";

function moveFile(sourceFile: string, targetFile: string): void {
  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  try {
    fs.renameSync(sourceFile, targetFile);
  } catch {
    fs.copyFileSync(sourceFile, targetFile);
    fs.rmSync(sourceFile, { force: true });
  }
}

function buildStagedImageFile(
  stageDir: string,
  productName: string,
  watermarkText: string,
  imageIndex: number,
  sourceFile: string
): string {
  const ext = path.extname(sourceFile) || ".png";
  const baseName = sanitizeFileName(productName + watermarkText + String(imageIndex).padStart(2, "0"));
  return path.join(stageDir, baseName + ext);
}

function buildProductFolder(shopFolder: string, productName: string, recordIdentity: string, imageIndex: number): string {
  return path.join(
    shopFolder,
    sanitizeFileName(`${productName}-${recordIdentity}-水印${String(imageIndex).padStart(2, "0")}`)
  );
}

export function isCanonicalRawMainImageFileName(name: string): boolean {
  return /^generated-\d+\.(?:png|jpe?g|webp)$/i.test(name);
}

export function quarantineRecoveredMainImageCollage(options: {
  rawImageFile: string;
  paidImageProductLedgerDir: string;
  slot: number;
}): { archiveDir: string; archivedFiles: string[] } {
  const record = readPaidImageSlotRecord({ productDir: options.paidImageProductLedgerDir, slot: options.slot });
  if (!record || record.state !== "completed" || !record.resultFile || !record.resultDigest) {
    throw new Error(`Rejected collage slot ${options.slot} cannot be safely invalidated from ledger state ${record?.state || "missing"}`);
  }
  const archive = archiveRejectedMainImageCollage({
    imageFile: options.rawImageFile,
    archiveRoot: path.join(options.paidImageProductLedgerDir, "rejected-collage"),
    slot: options.slot
  });
  fs.copyFileSync(
    path.join(options.paidImageProductLedgerDir, "slots", `${String(options.slot).padStart(2, "0")}.json`),
    path.join(archive.archiveDir, "slot-record.json"),
    fs.constants.COPYFILE_EXCL
  );
  fs.copyFileSync(record.resultFile, path.join(archive.archiveDir, "paid-result.png"), fs.constants.COPYFILE_EXCL);
  invalidateCompletedPaidImageSlot({
    productDir: options.paidImageProductLedgerDir,
    slot: options.slot,
    expectedPromptDigest: record.promptDigest,
    expectedResultDigest: record.resultDigest,
    reason: `${MAIN_IMAGE_COLLAGE_REJECTION_CODE}: recovered completed output failed the single-poster gate; evidence=${archive.archiveDir}`
  });
  if (fs.existsSync(record.resultFile) && sha256File(record.resultFile) === record.resultDigest) {
    fs.rmSync(record.resultFile, { force: true });
  }
  const rawDir = path.dirname(options.rawImageFile);
  const runtimeArchiveDir = path.join(archive.archiveDir, "runtime-files");
  fs.mkdirSync(runtimeArchiveDir, { recursive: true });
  const prefix = path.basename(options.rawImageFile);
  for (const name of fs.readdirSync(rawDir).filter((entry) => entry === prefix || entry.startsWith(`${prefix}.`))) {
    moveFile(path.join(rawDir, name), path.join(runtimeArchiveDir, name));
  }
  return archive;
}

function stageWatermarkedFile(options: {
  stageDir: string;
  productName: string;
  watermarkText: string;
  imageIndex: number;
  watermarkedFile: string;
}): string {
  const stagedFile = buildStagedImageFile(
    options.stageDir,
    options.productName,
    options.watermarkText,
    options.imageIndex,
    options.watermarkedFile
  );
  if (fs.existsSync(stagedFile)) {
    fs.rmSync(stagedFile, { force: true });
  }
  moveFile(options.watermarkedFile, stagedFile);
  return stagedFile;
}

async function recoverExistingRoundOutputs(options: {
  roundDir: string;
  stageDir: string;
  productName: string;
  resolveWatermarkText: (imageIndex: number) => string;
  startImageIndex: number;
  protectedFrameFile?: string;
  paidImageProductLedgerDir: string;
}): Promise<
  Array<{
    stagedFile: string;
    rawImageFile?: string;
    imageIndex: number;
  }>
> {
  const recovered: Array<{
    stagedFile: string;
    rawImageFile?: string;
    imageIndex: number;
  }> = [];

  const startImageIndex = options.startImageIndex;
  const rawDir = path.join(options.roundDir, "openai-compatible", "raw");
  const rawCandidates = fs.existsSync(rawDir)
    ? fs.readdirSync(rawDir)
        .filter(isCanonicalRawMainImageFileName)
        .map((name) => path.join(rawDir, name))
        .filter(isFullyDecodableImageFile)
    : [];
  const rawByLocalIndex = new Map(
    rawCandidates.flatMap((file) => {
      const match = /^generated-(\d+)/i.exec(path.basename(file));
      return match ? [[Number(match[1]), file] as const] : [];
    })
  );
  const normalizedRawIndexes = new Set<number>();
  const framedRawIndexes = new Set<number>();
  for (const [localIndex, rawImageFile] of [...rawByLocalIndex]) {
    try {
      await assertMainImageIsSinglePoster({ imageFile: rawImageFile });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!isMainImageCollageRejectionReason(message)) throw error;
      const slot = options.startImageIndex + localIndex - 1;
      quarantineRecoveredMainImageCollage({
        rawImageFile,
        paidImageProductLedgerDir: options.paidImageProductLedgerDir,
        slot
      });
      rawByLocalIndex.delete(localIndex);
      continue;
    }
    const normalization = await ensureSquareMainImageFile({
      sourceFile: rawImageFile,
      evidenceDir: path.join(options.roundDir, "provider-original")
    });
    if (normalization.changed) {
      normalizedRawIndexes.add(localIndex);
    }
    if (await ensureMainImageFrameApplied(rawImageFile, options.protectedFrameFile)) {
      framedRawIndexes.add(localIndex);
    }
  }
  const existingStagedFiles = listImageFiles(options.stageDir);
  let invalidStagedFileFound = false;
  for (const stagedFile of existingStagedFiles) {
    const globalIndexMatch = /(\d+)(?=\.[^.]+$)/.exec(path.basename(stagedFile));
    const imageIndex = Number(globalIndexMatch?.[1]);
    const localIndex = imageIndex - startImageIndex + 1;
    const rawImageFile = rawByLocalIndex.get(localIndex);
    const expectedWatermarkText = Number.isInteger(imageIndex) ? options.resolveWatermarkText(imageIndex) : "";
    const stagedShapeValid = (() => {
      try {
        return (
          isFullyDecodableImageFile(stagedFile) &&
          evaluateMainImageSquareRule(readImageDimensions(stagedFile)).action === "reuse"
        );
      } catch {
        return false;
      }
    })();
    if (
      !rawImageFile ||
      !expectedWatermarkText ||
      !path.basename(stagedFile).includes(expectedWatermarkText) ||
      normalizedRawIndexes.has(localIndex) ||
      framedRawIndexes.has(localIndex) ||
      !stagedShapeValid
    ) {
      fs.rmSync(stagedFile, { force: true });
      invalidStagedFileFound = true;
      continue;
    }
    recovered.push({
      stagedFile,
      rawImageFile,
      imageIndex
    });
  }
  recovered.sort((left, right) => left.imageIndex - right.imageIndex);
  if (existingStagedFiles.length > 0 && !invalidStagedFileFound) {
    return recovered;
  }
  if (invalidStagedFileFound) {
    for (const item of recovered) {
      fs.rmSync(item.stagedFile, { force: true });
    }
    recovered.length = 0;
  }

  const watermarkDir = path.join(options.roundDir, "watermark");
  const existingRawFiles = [...rawByLocalIndex.entries()].sort((left, right) => left[0] - right[0]);
  if (existingRawFiles.length === 0) {
    return recovered;
  }

  const watermarkCandidates = existingRawFiles.filter(([, rawFile]) => fs.existsSync(rawFile));
  if (watermarkCandidates.length === 0) {
    return recovered;
  }

  for (const [localIndex, rawImageFile] of watermarkCandidates) {
    const imageIndex = startImageIndex + localIndex - 1;
    const watermarkText = options.resolveWatermarkText(imageIndex);
    const [watermarkedFile] = await applyLocalWatermark({
      inputFiles: [rawImageFile],
      outputDir: path.join(watermarkDir, String(imageIndex).padStart(2, "0")),
      watermarkText,
      protectedFrameFile: options.protectedFrameFile
    });
    const stagedFile = stageWatermarkedFile({
      stageDir: options.stageDir,
      productName: options.productName,
      watermarkText,
      imageIndex,
      watermarkedFile
    });
    recovered.push({
      stagedFile,
      rawImageFile,
      imageIndex
    });
  }

  return recovered.sort((left, right) => left.imageIndex - right.imageIndex);
}

export const MAIN_IMAGE_REUSE_IDENTITY_FILE = "reuse-identity.json";

interface MainImageReuseIdentity {
  sourceImagePath?: string;
  sourceImageName?: string;
  feishuRecordId?: string;
}

function normalizeIdentityPath(filePath: string | undefined): string {
  return filePath ? path.resolve(filePath) : "";
}

function writeMainImageReuseIdentity(taskDir: string, identity: MainImageReuseIdentity): void {
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(
    path.join(taskDir, MAIN_IMAGE_REUSE_IDENTITY_FILE),
    JSON.stringify(
      {
        ...identity,
        sourceImagePath: normalizeIdentityPath(identity.sourceImagePath)
      },
      null,
      2
    ) + "\n",
    "utf8"
  );
}

export function seedCurrentProductMainImageReuse(options: {
  runtimeDir: string;
  taskId: string;
  sourceImagePath: string;
  sourceImageName?: string;
  feishuRecordId?: string;
}): { copiedRawImageCount: number; sourceTaskDir?: string } {
  const targetTaskDir = ensureTaskDir(options.runtimeDir, options.taskId);
  const targetIdentity: MainImageReuseIdentity = {
    sourceImagePath: normalizeIdentityPath(options.sourceImagePath),
    sourceImageName: options.sourceImageName || path.basename(options.sourceImagePath),
    feishuRecordId: options.feishuRecordId
  };
  writeMainImageReuseIdentity(targetTaskDir, targetIdentity);
  return { copiedRawImageCount: 0 };
}

function finalizeProductFolders(
  stagedFiles: Array<{
    stagedFile: string;
    rawImageFile?: string;
    shopFolder: string;
    promptIndex: number;
    promptWordFile?: string;
    submitId?: string;
    imageIndex: number;
  }>,
  productName: string,
  recordIdentity: string
): MainImageGeneratedFile[] {
  const generatedFiles: MainImageGeneratedFile[] = [];

  for (const item of stagedFiles) {
    const productFolder = buildProductFolder(item.shopFolder, productName, recordIdentity, item.imageIndex);
    fs.mkdirSync(productFolder, { recursive: true });
    const shopRootFile = path.join(item.shopFolder, path.basename(item.stagedFile));
    if (fs.existsSync(shopRootFile)) {
      fs.rmSync(shopRootFile, { force: true });
    }
    moveFile(item.stagedFile, shopRootFile);
    const finalImageFile = path.join(productFolder, path.basename(shopRootFile));
    if (fs.existsSync(finalImageFile)) {
      fs.rmSync(finalImageFile, { force: true });
    }
    moveFile(shopRootFile, finalImageFile);
    generatedFiles.push({
      imageFile: finalImageFile,
      rawImageFile: item.rawImageFile,
      shopFolder: item.shopFolder,
      productFolder,
      storeName: path.basename(item.shopFolder),
      promptIndex: item.promptIndex,
      promptWordFile: item.promptWordFile,
      submitId: item.submitId
    });
  }

  return generatedFiles;
}

function buildSimulatedFiles(options: {
  taskDir: string;
  shopFolders: Array<{ shopFolder: string; watermarkText: string }>;
  brandedGenericName: string;
  sourceImagePath: string;
  promptFiles: string[];
  expectedImageCount: number;
  imagesPerShop: number;
  shopCodes: string[];
  recordIdentity: string;
}): MainImageGeneratedFile[] {
  const generatedFiles: MainImageGeneratedFile[] = [];
  const shopMap = shopFolderByCode(options.shopFolders);
  const assignments = resolveMainImageShopAssignments({
    shopCodes: options.shopCodes,
    imagesPerShop: options.imagesPerShop,
    totalImageCount: options.promptFiles.length * options.expectedImageCount
  });
  let imageIndex = 1;

  for (let promptIndex = 0; promptIndex < options.promptFiles.length; promptIndex += 1) {
    for (let itemIndex = 0; itemIndex < options.expectedImageCount; itemIndex += 1) {
      const assignment = assignments[imageIndex - 1];
      const shop = shopMap.get(assignment.shopCode);
      if (!shop) {
        throw new Error(`Simulated main image assignment missing shop folder for code: ${assignment.shopCode}`);
      }
      const productFolder = path.join(
        options.taskDir,
        "simulated-shops",
        sanitizeFileName(path.basename(shop.shopFolder)),
        sanitizeFileName(`${options.brandedGenericName}-${options.recordIdentity}-水印${String(imageIndex).padStart(2, "0")}`)
      );
      fs.mkdirSync(productFolder, { recursive: true });
      const imageFile = path.join(
        productFolder,
        path.basename(buildStagedImageFile(productFolder, options.brandedGenericName, shop.watermarkText, imageIndex, options.sourceImagePath))
      );
      fs.copyFileSync(options.sourceImagePath, imageFile);
      generatedFiles.push({
        imageFile,
        rawImageFile: options.sourceImagePath,
        shopFolder: shop.shopFolder,
        productFolder,
        storeName: path.basename(shop.shopFolder),
        promptIndex: promptIndex + 1,
        promptWordFile: options.promptFiles[promptIndex]
      });
      imageIndex += 1;
    }
  }

  fs.writeFileSync(
    path.join(options.taskDir, "main-image-generation-simulated.txt"),
    generatedFiles.map((item) => item.imageFile).join("\n") + "\n",
    "utf8"
  );
  return generatedFiles;
}

export async function generateMainImageAssets(options: {
  runtimeDir: string;
  taskId: string;
  shopRootDir: string;
  sourceImagePath: string;
  sellingPointText: string;
  brandedGenericName: string;
  brand?: string;
  wordFiles: string[];
  scenePrompts?: string[];
  sceneCaseId?: string;
  feishuPromptRevisionVerified?: boolean;
  imageGenerationProvider: ImageGenerationProvider;
  imageGenerationConfigFile: string;
  mainImageExpectedCount: number;
  mainImageCountStrategy: MainImageCountStrategy;
  promptCount?: number;
  shopCodes?: string[];
  imagesPerShop?: number;
  feishuRecordId?: string;
  feishuBatchFingerprint?: string;
  paidImageSubmissionLedgerDir?: string;
  archiveMainImageDir?: string;
  enforceVisualQuality?: boolean;
  simulateOnly: boolean;
  onProgress?: (message: string) => void;
}): Promise<MainImageArtifact> {
  const taskDir = ensureTaskDir(options.runtimeDir, options.taskId);
  const promptFile = writePromptSummary(taskDir, options.wordFiles);
  const shopFolders = filterShopFoldersByCodes(resolveShopFolders(options.shopRootDir), options.shopCodes);
  const promptCount = options.promptCount || 5;
  const shopCodes = options.shopCodes || shopFolders.map((item) => shopCodeFromFolder(item.shopFolder));
  const imagesPerShop = options.imagesPerShop || options.mainImageExpectedCount;
  const totalExpectedImageCount = promptCount * options.mainImageExpectedCount;
  const shopMap = shopFolderByCode(shopFolders);
  const assignments = resolveMainImageShopAssignments({
    shopCodes,
    imagesPerShop,
    totalImageCount: totalExpectedImageCount
  });
  if (options.wordFiles.length < promptCount) {
    throw new Error("Main image generation requires " + promptCount + " Word prompt file(s), got " + options.wordFiles.length + ".");
  }
  if (shopFolders.length < shopCodes.length) {
    throw new Error("Main image generation requires " + shopCodes.length + " shop folder(s), got " + shopFolders.length + ".");
  }
  const productName = inferBrandedGenericName(options.brandedGenericName, options.sellingPointText);
  const framePolicyBrand = options.brand?.trim() || "";
  const protectedFrameFile = framePolicyBrand && shouldApplyDefaultMainImageFrame(framePolicyBrand)
    ? DEFAULT_MAIN_IMAGE_FRAME_FILE
    : undefined;
  if (protectedFrameFile && !fs.existsSync(protectedFrameFile)) {
    throw new Error(`Required main image frame file not found: ${protectedFrameFile}`);
  }
  const providerSourceImagePath = protectedFrameFile
    ? await prepareMainImageFrameLayoutReference({
        sourceFile: options.sourceImagePath,
        frameFile: protectedFrameFile,
        outputFile: path.join(taskDir, "main-image-layout-reference.png")
      })
    : options.sourceImagePath;
  const reuseSeed = seedCurrentProductMainImageReuse({
    runtimeDir: options.runtimeDir,
    taskId: options.taskId,
    sourceImagePath: options.sourceImagePath,
    sourceImageName: path.basename(options.sourceImagePath),
    feishuRecordId: options.feishuRecordId
  });
  if (reuseSeed.copiedRawImageCount > 0) {
    options.onProgress?.(
      `Reused ${reuseSeed.copiedRawImageCount} current-product raw main image(s) from ${reuseSeed.sourceTaskDir || "previous task"}.`
    );
  }
  if (options.simulateOnly) {
    return {
      promptFile,
      generatedFiles: buildSimulatedFiles({
        taskDir,
        shopFolders,
        brandedGenericName: productName,
        sourceImagePath: options.sourceImagePath,
        promptFiles: options.wordFiles.slice(0, promptCount),
        expectedImageCount: options.mainImageExpectedCount,
        imagesPerShop,
        shopCodes,
        recordIdentity: options.feishuRecordId || options.taskId
      }),
      simulated: true
    };
  }

  requireOpenAiCompatibleImageProvider(options.imageGenerationProvider, "Main image generation");
  const imageGenerationConfig = readOpenAiCompatibleImageConfig(options.imageGenerationConfigFile);
  const videosBase64SubmitGate = createConcurrencyGate(
    resolveVideosBase64SubmitConcurrency(imageGenerationConfig.submitConcurrency)
  );
  const videosBase64SubmitCircuit = createPaidImageSubmitCircuit();
  if (!options.feishuBatchFingerprint || !options.feishuRecordId || !options.paidImageSubmissionLedgerDir) {
    throw new Error(
      "videos-base64 paid submission requires project-owned feishuBatchFingerprint, feishuRecordId, and paidImageSubmissionLedgerDir."
    );
  }
  const videosBase64ProductLedgerDir = paidImageProductLedgerDir(
    options.paidImageSubmissionLedgerDir,
    options.feishuBatchFingerprint,
    options.feishuRecordId
  );

  const stagedFiles: Array<{
    stagedFile: string;
    rawImageFile?: string;
    shopFolder: string;
    promptIndex: number;
    promptWordFile?: string;
    submitId?: string;
    imageIndex: number;
  }> = [];
  if (options.enforceVisualQuality && (options.scenePrompts?.length !== promptCount ||
      options.scenePrompts.some(prompt => !prompt.trim()))) {
    throw new Error(`Main-image scene adherence gate requires exactly ${promptCount} local-Qwen scene prompts.`);
  }
  const approved = options.enforceVisualQuality ? parseSelectedMainImageCopy(options.sellingPointText) : undefined;
  // Validate every Word source and compose the entire set before the first paid submission.
  const promptIndexes = Array.from({ length: promptCount }, (_, index) => index);
  const rounds = promptIndexes.map((promptIndex) => {
    const promptWordFile = options.wordFiles[promptIndex];
    const wordParagraphs = readSimpleWordDocument(promptWordFile);
    if (options.scenePrompts) {
      assertPromptWordRevisionMatches({
        paragraphs: wordParagraphs,
        sellingPointText: options.sellingPointText,
        scenePrompt: options.scenePrompts[promptIndex] || ""
      });
    }
    const basePromptText = buildImageEditPromptFromWord({
      paragraphs: wordParagraphs,
      promptWordFile
    });
    const promptVariants = Object.fromEntries(
      Array.from({ length: options.mainImageExpectedCount }, (_, variantIndex) => {
        const localIndex = variantIndex + 1;
        return [
          localIndex,
          buildMainImageProductionPrompt({
            basePromptText,
            roundIndex: promptIndex,
            variantIndex,
            hasFixedFrame: Boolean(protectedFrameFile),
            frameContract: MAIN_IMAGE_FRAME_SAFE_ZONE_PROMPT_CONTRACT
          })
        ];
      })
    );
    return { promptWordFile, promptVariants };
  });
  const allPrompts = rounds.flatMap(({ promptVariants }) => Object.values(promptVariants));
  if (new Set(allPrompts).size !== totalExpectedImageCount) {
    throw new Error("Main image plan contains duplicate or missing slot prompts.");
  }
  const readPaidSlots = () => Array.from({length: totalExpectedImageCount}, (_, i) =>
    readPaidImageSlotRecord({productDir: videosBase64ProductLedgerDir, slot: i + 1})
  ).filter((slot): slot is NonNullable<typeof slot> => !!slot);
  if (fs.existsSync(videosBase64ProductLedgerDir)) assertOriginalFailedPrompts(readPaidSlots(), allPrompts);
  const processPromptRound = async (promptIndex: number, onlyIndex?: number) => {
    const roundStagedFiles: typeof stagedFiles = [];
    const roundStartImageIndex = promptIndex * options.mainImageExpectedCount + 1;
    const { promptWordFile, promptVariants } = rounds[promptIndex];
    const promptText = promptVariants[1];

    const roundDir = path.join(taskDir, "main-image-" + String(promptIndex + 1).padStart(2, "0"));
    const stageDir = path.join(taskDir, "staged", String(promptIndex + 1).padStart(2, "0"));
    const watermarkOutputDir = path.join(roundDir, "watermark");
    fs.mkdirSync(roundDir, { recursive: true });
    fs.writeFileSync(path.join(roundDir, "slot-prompts.json"), JSON.stringify(promptVariants, null, 2), "utf8");
    fs.writeFileSync(path.join(roundDir, "image2-prompt.txt"), promptText + "\n", "utf8");

    const recoveredFiles = await recoverExistingRoundOutputs({
      roundDir,
      stageDir,
      productName,
      resolveWatermarkText: (candidateImageIndex) => {
        const assignment = assignments[candidateImageIndex - 1];
        const shop = assignment ? shopMap.get(assignment.shopCode) : undefined;
        if (!shop) {
          throw new Error(`Recovered main image assignment missing shop folder for image ${candidateImageIndex}.`);
        }
        return shop.watermarkText;
      },
      startImageIndex: roundStartImageIndex,
      protectedFrameFile,
      paidImageProductLedgerDir: videosBase64ProductLedgerDir
    });

    for (const recovered of recoveredFiles) {
      const assignment = assignments[recovered.imageIndex - 1];
      const shop = assignment ? shopMap.get(assignment.shopCode) : undefined;
      if (!shop) {
        throw new Error(`Recovered main image assignment missing shop folder for image ${recovered.imageIndex}.`);
      }
      roundStagedFiles.push({
        stagedFile: recovered.stagedFile,
        rawImageFile: recovered.rawImageFile,
        shopFolder: shop.shopFolder,
        promptIndex: promptIndex + 1,
        promptWordFile,
        imageIndex: recovered.imageIndex
      });
    }

    const recoveredLocalIndexes = recoveredFiles.map((recovered) => recovered.imageIndex - roundStartImageIndex + 1);
    const missingLocalIndexes = resolveMissingFixedImageIndexes(recoveredLocalIndexes, options.mainImageExpectedCount)
      .filter(index => onlyIndex === undefined || onlyIndex === index);
    const remainingImageCount =
      options.mainImageCountStrategy === "accept_all" && recoveredFiles.length > 0
        ? 0
        : missingLocalIndexes.length;

    if (
      options.mainImageCountStrategy !== "accept_all" &&
      recoveredFiles.length >= options.mainImageExpectedCount
    ) {
      return roundStagedFiles;
    }
    if (remainingImageCount === 0) {
      return roundStagedFiles;
    }

    const requestedPaidSlots = missingLocalIndexes.map((localIndex) => promptIndex * options.mainImageExpectedCount + localIndex);
    const paidResumePlan = summarizeVideosBase64PaidResumePlan(videosBase64ProductLedgerDir, requestedPaidSlots);
    options.onProgress?.(
      paidResumePlan
        ? `Prompt ${promptIndex + 1}/${promptCount}: missing fixed slots=${formatSlotList(
            requestedPaidSlots
          )}; paid submit slots=${formatSlotList(paidResumePlan.submitSlots)}; reuse slots=${formatSlotList(
            paidResumePlan.reuseSlots
          )}; poll slots=${formatSlotList(paidResumePlan.pollSlots)}.`
        : `Prompt ${promptIndex + 1}/${promptCount}: generating ${remainingImageCount} image(s).`
    );
    const generationResults = await generateWithOpenAiCompatibleProvider({
      configFile: options.imageGenerationConfigFile,
      promptText,
      promptTextByImageIndex: promptVariants,
      sourceImagePath: providerSourceImagePath,
      downloadDir: path.join(roundDir, "openai-compatible", "raw"),
      expectedImageCount: remainingImageCount,
      requestedImageIndexes: missingLocalIndexes,
      videosBase64SubmitGate,
      videosBase64SubmitCircuit,
      paidImageLedger: {
        rootDir: options.paidImageSubmissionLedgerDir as string,
        batchFingerprint: options.feishuBatchFingerprint as string,
        recordId: options.feishuRecordId as string,
        expectedSlotCount: totalExpectedImageCount,
        slotOffset: promptIndex * options.mainImageExpectedCount,
        owner: {
          runId: path.basename(options.runtimeDir),
          taskId: options.taskId,
          pid: process.pid
        }
      },
      feishuPromptRevisionVerified: options.feishuPromptRevisionVerified,
      onProgress: (message) => options.onProgress?.(`Prompt ${promptIndex + 1}/${promptCount}: ${message}`)
    });

    for (const result of generationResults) {
      await assertMainImageIsSinglePoster({ imageFile: result.file });
      const normalization = await ensureSquareMainImageFile({
        sourceFile: result.file,
        evidenceDir: path.join(roundDir, "provider-original")
      });
      if (normalization.changed) {
        options.onProgress?.(
          `Prompt ${promptIndex + 1}/${promptCount}: normalized provider output ${path.basename(result.file)} from ${normalization.sourceDimensions.width}x${normalization.sourceDimensions.height} to ${normalization.outputDimensions.width}x${normalization.outputDimensions.height}.`
        );
      }
      await ensureMainImageFrameApplied(result.file, protectedFrameFile);
    }

    const watermarkedFiles: string[] = [];
    for (let itemIndex = 0; itemIndex < generationResults.length; itemIndex += 1) {
      const assignedImageIndex = roundStartImageIndex + missingLocalIndexes[itemIndex] - 1;
      const assignment = assignments[assignedImageIndex - 1];
      const shop = assignment ? shopMap.get(assignment.shopCode) : undefined;
      if (!shop) {
        throw new Error(`Generated main image assignment missing shop folder for image ${assignedImageIndex}.`);
      }
      const [watermarkedFile] = await applyLocalWatermark({
        inputFiles: [generationResults[itemIndex].file],
        outputDir: path.join(watermarkOutputDir, assignment.shopCode),
        watermarkText: shop.watermarkText,
        protectedFrameFile
      });
      watermarkedFiles.push(watermarkedFile);
    }

    if (watermarkedFiles.length === 0) {
      throw new Error("No watermarked files were saved for prompt " + (promptIndex + 1) + ".");
    }

    for (let itemIndex = 0; itemIndex < watermarkedFiles.length; itemIndex += 1) {
      const rawFile = generationResults[itemIndex]?.file;
      const watermarkedFile = watermarkedFiles[itemIndex];
      const imageIndex = roundStartImageIndex + missingLocalIndexes[itemIndex] - 1;
      const assignment = assignments[imageIndex - 1];
      const shop = assignment ? shopMap.get(assignment.shopCode) : undefined;
      if (!shop) {
        throw new Error(`Staged main image assignment missing shop folder for image ${imageIndex}.`);
      }

      const stagedFile = stageWatermarkedFile({
        stageDir,
        productName,
        watermarkText: shop.watermarkText,
        imageIndex,
        watermarkedFile
      });

      roundStagedFiles.push({
        stagedFile,
        rawImageFile: rawFile,
        shopFolder: shop.shopFolder,
        promptIndex: promptIndex + 1,
        promptWordFile,
        submitId: generationResults[itemIndex]?.submitId,
        imageIndex
      });
    }
    options.onProgress?.(`Prompt ${promptIndex + 1}/${promptCount}: staged ${watermarkedFiles.length} image(s).`);
    return roundStagedFiles;
  };

  const productDir = paidImageProductLedgerDir(
    options.paidImageSubmissionLedgerDir,
    options.feishuBatchFingerprint,
    options.feishuRecordId
  );
  let paidReplayPreflightSummary = fs.existsSync(productDir)
    ? summarizePaidImageProductLedger(productDir)
    : undefined;
  if (paidReplayPreflightSummary && paidReplayPreflightSummary.reserved > 0) {
    try {
      const recoveredSlots = await recoverOrphanedPaidImageReservations({
        configFile: options.imageGenerationConfigFile,
        productDir,
        expectedSlotCount: paidReplayPreflightSummary.expectedSlotCount,
        onProgress: options.onProgress
      });
      if (recoveredSlots.length === 0) {
        throw new Error("existing reserved paid slots produced no reconciliation outcome");
      }
      videosBase64SubmitCircuit.reset();
      options.onProgress?.(
        `Preflight safely released orphaned fixed slots ${formatSlotList(recoveredSlots)} after authenticated no-acceptance proof.`
      );
      paidReplayPreflightSummary = summarizePaidImageProductLedger(productDir);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw normalizeImageGenerationError(
        `paid submission safety block: existing reserved slots must reconcile before any new paid POST; ${message}`
      );
    }
  }
  if (paidReplayPreflightSummary && paidReplayPreflightSummary.ambiguous > 0) {
    try {
      const reconciliation = await reconcileStrictProviderLogOutcome({
        configFile: options.imageGenerationConfigFile,
        productDir,
        taskDir,
        expectedImagesPerRound: options.mainImageExpectedCount,
        onProgress: options.onProgress
      });
      if (reconciliation.slots.length === 0) {
        throw new Error("existing ambiguous paid slots produced no reconciliation outcome");
      }
      videosBase64SubmitCircuit.reset();
      options.onProgress?.(reconciliation.kind === "no_acceptance"
        ? `Preflight proved zero-billed no-acceptance for fixed slots ${formatSlotList(reconciliation.slots)}; only those slots may submit again.`
        : `Preflight recovered accepted provider tasks for fixed slots ${formatSlotList(reconciliation.slots)}; polling the original tasks without paid replay.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw normalizeImageGenerationError(
        `paid submission safety block: existing ambiguous slots must reconcile before any new paid POST; ${message}`
      );
    }
  }
  const probePlan = () => {
    if (!fs.existsSync(productDir)) return undefined;
    const slots = readPaidSlots();
    return slots.length === totalExpectedImageCount ? planFailedImageProbe(slots, Date.now()) : undefined;
  };
  const enforceCooldown = (probe: ReturnType<typeof probePlan>) => {
    if (probe && probe.deferMs > 0) {
      throw normalizeImageGenerationError(
        `main_images_generated: paid image provider service circuit open for slot ${probe.slot}; retry after ${Math.max(1000, probe.deferMs)}ms.`
      );
    }
  };
  let roundFailure: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const probe = probePlan();
      enforceCooldown(probe);
      if (probe) {
        const offset = probe.slot - 1;
        options.onProgress?.(`Repeated terminal provider failures; verifying fixed slot ${probe.slot} before any other retries.`);
        await processPromptRound(Math.floor(offset / options.mainImageExpectedCount), offset % options.mainImageExpectedCount + 1);
        if (readPaidImageSlotRecord({productDir, slot: probe.slot})?.state !== "completed") {
          throw new Error("Single-slot retry did not produce a verified paid result.");
        }
      }
      const concurrentRounds = await settleConcurrentWork(
        promptIndexes.map((promptIndex) => processPromptRound(promptIndex)),
        "videos-base64 prompt rounds"
      );
      stagedFiles.push(...concurrentRounds.flat());
      roundFailure = undefined;
      break;
    } catch (error) {
      roundFailure = error;
      if (!fs.existsSync(productDir)) {
        break;
      }
      const summary = summarizePaidImageProductLedger(productDir);
      if (resolvePaidImageLedgerFailureDisposition(summary) !== "safety_block" || summary.reserved > 0) {
        break;
      }
      try {
        const reconciliation = await reconcileStrictProviderLogOutcome({
          configFile: options.imageGenerationConfigFile,
          productDir,
          taskDir,
          expectedImagesPerRound: options.mainImageExpectedCount,
          onProgress: options.onProgress
        });
        if (reconciliation.slots.length === 0) {
          break;
        }
        videosBase64SubmitCircuit.reset();
        options.onProgress?.(reconciliation.kind === "no_acceptance"
          ? `Provider logs proved zero-billed no-acceptance for fixed slots ${formatSlotList(reconciliation.slots)}; retrying only those slots.`
          : `Recovered accepted provider tasks for fixed slots ${formatSlotList(reconciliation.slots)}; polling the original tasks without paid replay.`
        );
        if (attempt > 0 && reconciliation.kind === "no_acceptance") {
          const original = error instanceof Error ? error.message : String(error);
          roundFailure = new Error(
            `${original}; provider_log_no_acceptance_reconciled; repeated gateway no-acceptance wave was reconciled safely; retry after 180000ms`
          );
          break;
        }
      } catch (reconciliationError) {
        const original = error instanceof Error ? error.message : String(error);
        const reconciliationMessage =
          reconciliationError instanceof Error ? reconciliationError.message : String(reconciliationError);
        roundFailure = new Error(`${original}; automatic provider-log reconciliation declined: ${reconciliationMessage}`);
        break;
      }
    }
  }
  if (roundFailure) {
    if (fs.existsSync(productDir)) {
      const summary = summarizePaidImageProductLedger(productDir);
      if (resolvePaidImageLedgerFailureDisposition(summary) === "safety_block") {
        const original = roundFailure instanceof Error ? roundFailure.message : String(roundFailure);
        throw normalizeImageGenerationError(
          `paid submission safety block: paid image ledger has ambiguous=${summary.ambiguous}, reserved=${summary.reserved}; original: ${original}`
        );
      }
      if (summary.ambiguous === 0 && summary.reserved === 0 && (summary.submitted > 0 || summary.failedBeforeAcceptance > 0)) {
        const original = roundFailure instanceof Error ? roundFailure.message : String(roundFailure);
        throw normalizeImageGenerationError(
          `${original}; paid_image_ledger_safe_external_wait: ambiguous=0, reserved=0, submitted=${summary.submitted}, failed_before_acceptance=${summary.failedBeforeAcceptance}, completed=${summary.completed}`
        );
      }
    }
    enforceCooldown(probePlan());
    throw roundFailure;
  }
  stagedFiles.sort((left, right) => left.imageIndex - right.imageIndex);
  let sceneImageSet: string | undefined;
  if (options.enforceVisualQuality && approved && options.scenePrompts) {
    const qualityImageFiles = stagedFiles.map((item) => {
      if (!item.rawImageFile || !fs.existsSync(item.rawImageFile)) {
        throw new Error(`Main-image visual quality gate is missing raw image ${item.imageIndex}.`);
      }
      const unframedFile = `${item.rawImageFile}.unframed.png`;
      return fs.existsSync(unframedFile) ? unframedFile : item.rawImageFile;
    });
    let qualityReport;
    try {
      qualityReport = await inspectMainImageSetVisualQuality({
        imageFiles: qualityImageFiles,
        reportFile: path.join(taskDir, "main-image-visual-quality-report.json"),
        expectedImageCount: totalExpectedImageCount,
        imagesPerRound: options.mainImageExpectedCount
      });
      const issueCodes = qualityReport.issues.map((issue) => issue.code).join(", ") || "none";
      options.onProgress?.(
        qualityReport.ok
          ? `Main-image visual quality audit recorded: ${qualityReport.actualImageCount} images; warm-gold dominant ${qualityReport.goldDominantCount}/${qualityReport.maxGoldDominantCount}.`
          : `Main-image visual quality advisory recorded without blocking delivery: issues=${issueCodes}; images=${qualityReport.actualImageCount}.`
      );
    } catch (error) {
      options.onProgress?.(
        `Main-image visual quality audit unavailable without blocking delivery: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    const sceneAuditImages = stagedFiles.map((item) => {
      if (!item.rawImageFile || !fs.existsSync(item.rawImageFile)) {
        throw new Error(`Main-image scene adherence audit is missing final raw image ${item.imageIndex}.`);
      }
      const scenePrompt = options.scenePrompts?.[item.promptIndex - 1];
      if (!scenePrompt) {
        throw new Error(`Main-image scene adherence audit is missing scene prompt ${item.promptIndex}.`);
      }
      return {
        imageIndex: item.imageIndex,
        imageFile: item.rawImageFile,
        scenePrompt,
        frameFile: protectedFrameFile
      };
    });
    let sceneReport;
    try {
      sceneReport = await inspectMainImageSceneAdherence({
        images: sceneAuditImages,
        approved,sourceImagePath:options.sourceImagePath,
        reportFile: path.join(taskDir, "main-image-scene-adherence-report.json"),
        onProgress: options.onProgress
      });
      const diversity = diversityBySlot(qualityReport, totalExpectedImageCount);
      const scores = sceneReport.items.map(item => ({
        slot: item.imageIndex, ...scorePoster(item, diversity[item.imageIndex - 1])
      }));
      atomicWriteJson(path.join(taskDir, "poster-scores.json"), {
        rubric: POSTER_RUBRIC, weights, scores, unverified: sceneReport.failures
      });
      options.onProgress?.("主图六维评估符合学习条件 " + scores.filter(s => s.eligible).length + "/" + totalExpectedImageCount);
      const rejectedImages = sceneReport.items
        .filter((item) => !isMainImageSceneAdherenceAccepted(item))
        .map((item) => item.imageIndex);
      rejectedImages.push(...(sceneReport.failures||[]).map(f=>f.imageIndex));
      options.onProgress?.(
        sceneReport.ok
          ? `Local vision scene adherence audit recorded: ${sceneReport.items.length} images; model=${sceneReport.model}.`
          : `Local vision scene adherence advisory recorded without blocking delivery: images=${rejectedImages.join(",") || "unknown"}; model=${sceneReport.model}.`
      );
    } catch (error) {
      options.onProgress?.(
        `Local vision scene adherence audit unavailable without blocking delivery: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    try {
      const source = {
        batch: options.feishuBatchFingerprint, record: options.feishuRecordId,
        taskId: options.taskId, revision: digestMainImagePromptSource(options.sellingPointText),
        prompts: options.scenePrompts, qualityReport
      };
      const report = sceneReport;
      sceneImageSet = captureImages(library, source, options.sceneCaseId, caseId =>
        recordSceneImages(library, caseId, source, stagedFiles.map(item => {
          const prompt = rounds[item.promptIndex - 1].promptVariants[(item.imageIndex - 1) % options.mainImageExpectedCount + 1];
          const paid = readPaidImageSlotRecord({ productDir, slot: item.imageIndex });
          if (paid?.state !== "completed" || paid.promptDigest !== sha256Text(prompt)) {
            throw new Error(`Slot ${item.imageIndex} lacks a completed payment record for this exact prompt. Skipping mixed-revision feedback.`);
          }
          return {
            slot: item.imageIndex, round: item.promptIndex, shop: shopCodeFromFolder(item.shopFolder),
            prompt, imageDigest: sha256File(item.stagedFile), rawImageDigest: sha256File(item.rawImageFile!)
          };
        }), report));
      if (sceneImageSet) options.onProgress?.("Local scene feedback image set: " + sceneImageSet);
      else options.onProgress?.("Scene feedback unavailable. Production continues.");
    } catch {
      console.warn("Scene feedback progress unavailable.");
    }
  }

  return {
    promptFile,
    sceneImageSet,
    generatedFiles: finalizeProductFolders(stagedFiles, productName, options.feishuRecordId || options.taskId),
    simulated: false
  };
}
