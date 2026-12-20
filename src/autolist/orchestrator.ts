import { foreground } from "./scene-priority-action.js";
import { library } from "./scene-learning.js";
import { sha256File } from "./paid-image-submission-ledger.js";
import fs from "node:fs";
import path from "node:path";
import { inspectDecodedImageFile } from "../utils/image-integrity.js";
import { generatePosterScenesWithLocalQwen, validateScenePlanArtifact } from "./qwen-scene-planner.js";
import { writeScenePromptWordFiles } from "./scene-word-docs.js";
import { generateMainImageAssets } from "./main-image-assets.js";
import {
  recoverMainImageArtifactForPublish,
  repairMainImageArtifactShapes
} from "./main-image-square-action.js";
import { archiveUnwatermarkedMainImages, resolveArchiveProductName } from "./archive-main-images.js";
import { appendProcessedImages, readProcessedImages } from "./file-batch.js";
import { auditMainImageGeneration, auditPublishMainImageSubset, collectFeishuProductAssetFiles, summarizeFeishuBatchProgress } from "./audit-rules.js";
import { buildFeishuBatchFingerprint } from "./feishu-batch-rules.js";
import { commitMainImageCopySelectionsForBatch } from "./main-image-copy-selection-history.js";
import {
  loadFeishuProductRecords,
  loadFeishuProductRuntimeRecord,
  resolvePendingFeishuProductSourceImagesFromRecords
} from "./feishu-products.js";
import { getProductCategoryPlan } from "./product-category.js";
import { enrichDistributedTitleSheets } from "./metadata.js";
import { cleanupAfterPublish, cleanupStaleRunHistory } from "./cleanup.js";
import { resolvePublishRuntimeDirsForCleanup } from "./cleanup-rules.js";
import { buildAutoListingPreflightSummary } from "./preflight.js";
import { readOperationManual } from "./operation-manual.js";
import { prepareTestRunOutputs } from "./prepare-test-run.js";
import { mergePublishArtifactWithSafeManifest, publishDistributedProducts, selectLatestBlockingPublishResult } from "./publish.js";
import { attachQualificationFiles } from "./qualifications.js";
import { recoverArtifactsFromWordFiles, recoverDistributedFoldersFromShopRoot } from "./resume.js";
import { distributeProductFoldersToShops } from "./shop-distribution.js";
import { assertTitleDistributionTargets, distributeTitleSheets, generateTitleSheets } from "./title-sheets.js";
import { resolveAutoListingJob } from "./config.js";
import { assertRuleTextIntegrity } from "./rule-text.js";
import { applyResumeTaskId, createEvent, createRunState, failTask, getPlannedSteps, markRunCompleted, markRunFailed, markRunPaused, recordTaskProgress } from "./state-machine.js";
import { assertDoudianPublishSessionReady } from "../business/publish-from-spu.js";
import { logError, logInfo, setLogFile } from "../utils/logger.js";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { loadPublishManifest, type PublishProductIdentity } from "./publish-manifest.js";
import { hasCompleteProductPublishCoverage, isProductFullyProcessed } from "./processed-completion-rules.js";
import { paidImageBatchLedgerDir, removePaidImageBatchLedger, removePaidImageProductLedger } from "./paid-image-submission-ledger.js";
import type {
  AutoListingEvent,
  AutoListingJobFile,
  AutoListingRunResult,
  AutoListingRunState,
  AutoListingTaskError,
  ImageTaskState,
  ImageGenerationProvider
} from "./types.js";
import type { ProductListPreflightMode } from "../business/publish-from-spu/publish-rules.js";
import {
  buildAutoListingBusinessRuleFingerprint,
  canResumeAutoListingArtifacts
} from "./business-rule-fingerprint.js";
import { normalizeAutoListingStep } from "./types.js";
import { completedProductEvidenceRoot, saveCompletedProductEvidence } from "./completion-evidence.js";
import { applyVerifiedFeishuSourceCorrection, type FeishuSourceCorrection } from "./feishu-source-correction-rules.js";
import {
  createMainImagePromptRevision,
  digestMainImagePromptSource,
  selectNextFeishuMainImageSellingPointText
} from "./main-image-prompt-revision-rules.js";

interface ManualReadRecord {
  step: string;
  filePath: string;
  readCount: number;
  firstReadAt: string;
  lastReadAt: string;
}

function shouldPreflightDoudianPublishSession(input: {
  simulateOnly: boolean;
  startStep: string;
  endStep: string;
}): boolean {
  if (input.simulateOnly) {
    return false;
  }
  const allSteps = getPlannedSteps();
  const normalizedStartStep = normalizeAutoListingStep(input.startStep as any);
  const normalizedEndStep = normalizeAutoListingStep(input.endStep as any);
  const startIndex = normalizedStartStep === "source_images_discovered" ? 1 : Math.max(1, allSteps.indexOf(normalizedStartStep));
  const endIndex = Math.max(startIndex, allSteps.indexOf(normalizedEndStep));
  return allSteps.slice(startIndex, endIndex + 1).includes("published");
}

function manualReadSummary(manualReadMap: Map<string, ManualReadRecord>): ManualReadRecord[] {
  return Array.from(manualReadMap.values()).sort((a, b) => {
    const stepCompare = a.step.localeCompare(b.step, "zh-CN");
    if (stepCompare !== 0) {
      return stepCompare;
    }
    return a.filePath.localeCompare(b.filePath, "zh-CN");
  });
}

function filterResumeSourceImage(images: string[], resumeSourceImagePath: string): string[] {
  if (!resumeSourceImagePath) {
    return images;
  }
  if (!images.length) {
    return [];
  }
  const resolvedResumePath = path.resolve(resumeSourceImagePath);
  const selected = images.filter((imagePath) => path.resolve(imagePath) === resolvedResumePath);
  if (!selected.length) {
    throw new Error(`Resume source image was not found in the current source list: ${resolvedResumePath}`);
  }
  return selected;
}

function writeJson(filePath: string, value: unknown): void {
  atomicWriteJson(filePath, value);
}

function redactSensitiveText(value: string): string {
  return value
    .replace(/(authorization|bearer|api[-_]?key|secret|token|cookie)(["'\s:=]+)([^"'\s,}]+)/gi, "$1$2[redacted]")
    .replace(/(app_secret|appSecret|tenant_access_token|tenantAccessToken)(["'\s:=]+)([^"'\s,}]+)/gi, "$1$2[redacted]");
}

function appendEvent(filePath: string, event: AutoListingEvent): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify({ ...event, message: redactSensitiveText(event.message) })}\n`, "utf8");
}

function collectProtectedCleanupAssetFiles(feishuProductDataFile: string): string[] {
  if (!feishuProductDataFile || !fs.existsSync(feishuProductDataFile)) {
    return [];
  }
  try {
    return collectFeishuProductAssetFiles(loadFeishuProductRecords(feishuProductDataFile));
  } catch {
    return [];
  }
}

function buildPublishProductIdentity(task: ImageTaskState, batchFingerprint: string | undefined): PublishProductIdentity {
  return {
    batchFingerprint,
    taskId: task.taskId,
    sourceImagePath: task.sourceImagePath,
    recordId: task.feishuProductRecord?.recordId,
    userCognitionName: task.feishuProductRecord?.userCognitionName || task.sellingPointArtifact?.userCognitionName,
    genericName: task.feishuProductRecord?.genericName || task.sellingPointArtifact?.brandedGenericName,
    productCategory: task.feishuProductRecord?.productCategory
  };
}

function persistState(stateFile: string, state: AutoListingRunState): void {
  writeJson(stateFile, state);
}

class AutoListingPausedError extends Error {
  constructor(
    readonly signalFile: string,
    readonly taskId?: string,
    readonly step?: string
  ) {
    super(`Auto-listing pause requested by signal file: ${signalFile}`);
    this.name = "AutoListingPausedError";
  }
}

class AutoListingStepError extends Error {
  constructor(
    readonly step: string,
    message: string,
    readonly cause?: unknown
  ) {
    super(message);
    this.name = "AutoListingStepError";
  }
}

function isPauseRequested(signalFile: string): boolean {
  return Boolean(signalFile && fs.existsSync(signalFile));
}

function assertNotPaused(signalFile: string, taskId?: string, step?: string): void {
  if (isPauseRequested(signalFile)) {
    throw new AutoListingPausedError(signalFile, taskId, step);
  }
}

function assertMainImageCompletionGate(input: {
  task: ImageTaskState;
  expectedPromptCount: number;
  expectedImagesPerPrompt: number;
  simulateOnly: boolean;
}): void {
  const generatedFiles = input.task.mainImageArtifact?.generatedFiles || [];
  const candidatePaths = generatedFiles.flatMap((item) => [item.imageFile, item.rawImageFile, item.productFolder].filter(Boolean) as string[]);
  const existingFiles = input.simulateOnly ? candidatePaths : candidatePaths.filter((filePath) => fs.existsSync(filePath));
  const imageDimensions = new Map(
    generatedFiles
      .flatMap((item) => [item.imageFile, item.rawImageFile].filter(Boolean) as string[])
      .filter((filePath) => fs.existsSync(filePath))
      .flatMap((filePath) => {
        try {
          return [[path.resolve(filePath), inspectDecodedImageFile(filePath)] as const];
        } catch {
          return [];
        }
      })
  );
  const audit = auditMainImageGeneration({
    tasks: [input.task],
    existingFiles,
    imageDimensions,
    expectedPromptCount: input.expectedPromptCount,
    expectedImagesPerPrompt: input.expectedImagesPerPrompt,
    simulateOnly: input.simulateOnly
  });
  if (!audit.ok) {
    const reason = audit.errors.map((issue) => issue.message).join("; ");
    throw new Error(`Main image completion gate failed: ${reason || "generated main images are incomplete"}`);
  }
}

function assertPublishMainImageSubsetGate(input: {
  task: ImageTaskState;
  expectedProductFolders: string[];
  simulateOnly: boolean;
}): void {
  const generatedFiles = input.task.mainImageArtifact?.generatedFiles || [];
  const candidatePaths = generatedFiles.flatMap((item) => [item.imageFile, item.rawImageFile, item.productFolder].filter(Boolean) as string[]);
  const existingFiles = input.simulateOnly ? candidatePaths : candidatePaths.filter((filePath) => fs.existsSync(filePath));
  const imageDimensions = new Map(
    generatedFiles
      .flatMap((item) => [item.imageFile, item.rawImageFile].filter(Boolean) as string[])
      .filter((filePath) => fs.existsSync(filePath))
      .map((filePath) => [path.resolve(filePath), inspectDecodedImageFile(filePath)] as const)
  );
  const audit = auditPublishMainImageSubset({
    taskId: input.task.taskId,
    generatedFiles,
    expectedProductFolders: input.expectedProductFolders,
    existingFiles,
    imageDimensions,
    simulateOnly: input.simulateOnly
  });
  if (!audit.ok) {
    throw new Error(`Publish main image subset gate failed: ${audit.errors.map((item) => item.message).join("; ")}`);
  }
}

async function executeTaskChain(
  task: ImageTaskState,
  runtimeDir: string,
  mainImageWorkDir: string,
  titleDir: string,
  titleCount: number,
  qualificationDir: string,
  feishuProductDataFile: string,
  shopRootDir: string,
  imageGenerationProvider: ImageGenerationProvider,
  imageGenerationConfigFile: string,
  mainImageExpectedCount: number,
  mainImageCountStrategy: "accept_all" | "require_exact" | "limit_to_count",
  cleanupAfterPublishEnabled: boolean,
  cleanupSourceImageAfterPublish: boolean,
  archiveMainImageDir: string,
  startStep: string,
  endStep: string,
  eventFile: string,
  pauseSignalFile: string,
  paidImageSubmissionLedgerDir: string,
  simulateOnly: boolean,
  feishuBatchFingerprint: string | undefined,
  resumeProductFolderNames: string[],
  productListPreflightMode: ProductListPreflightMode,
  protectedCleanupAssetFiles: string[],
  manualReadMap: Map<string, ManualReadRecord>,
  onProgress?: (task: ImageTaskState) => void,
  sourceCorrection?: FeishuSourceCorrection
): Promise<ImageTaskState> {
  let current = task;
  const markProgress = (): void => {
    onProgress?.(current);
  };
  const allSteps = getPlannedSteps();
  const normalizedStartStep = normalizeAutoListingStep(startStep as any);
  const normalizedEndStep = normalizeAutoListingStep(endStep as any);
  const startIndex =
    normalizedStartStep === "source_images_discovered" ? 1 : Math.max(1, allSteps.indexOf(normalizedStartStep));
  const endIndex = Math.max(startIndex, allSteps.indexOf(normalizedEndStep));
  const publishStepIndex = allSteps.indexOf("published");

  if (
    startIndex >= publishStepIndex &&
    feishuProductDataFile &&
    current.sourceImagePath &&
    (!current.sellingPointArtifact?.sellingPointText || !current.feishuProductRecord)
  ) {
    const feishuRuntimeRecord = loadFeishuProductRuntimeRecord({
      productDataFile: feishuProductDataFile,
      sourceImagePath: current.sourceImagePath,
      runtimeDir,
      taskId: current.taskId,
      sourceCorrection,
      lockedBatchFingerprint: feishuBatchFingerprint
    });
    current = {
      ...current,
      sellingPointArtifact: current.sellingPointArtifact || feishuRuntimeRecord.sellingPointArtifact,
      feishuProductRecord: feishuRuntimeRecord.record,
      lastUpdatedAt: new Date().toISOString(),
      notes: [...current.notes, "Recovered Feishu product identity for publish-stage resume."]
    };
    appendEvent(
      eventFile,
      createEvent("info", "resume", "Recovered Feishu product identity for publish-stage resume.", current.taskId)
    );
  }

  if (startIndex >= allSteps.indexOf("titles_generated") && !current.generatedProductFolders.length) {
    const recovered = recoverDistributedFoldersFromShopRoot({
      shopRootDir,
      requireWorkbook: startIndex >= publishStepIndex,
      expectedCount: titleCount,
      productNameCandidates: [
        current.feishuProductRecord?.userCognitionName || "",
        current.sellingPointArtifact?.userCognitionName || "",
        current.sellingPointArtifact?.brandedGenericName || ""
      ],
      expectedProductFolderNames: resumeProductFolderNames
    });
    current = {
      ...current,
      generatedProductFolders: current.generatedProductFolders.length
        ? current.generatedProductFolders
        : recovered.generatedProductFolders,
      shopDistributionArtifact:
        startIndex >= publishStepIndex
          ? current.shopDistributionArtifact || recovered.shopDistributionArtifact
          : current.shopDistributionArtifact,
      lastUpdatedAt: new Date().toISOString(),
      notes: [...current.notes, "Recovered distributed product folders from shop root directory."]
    };
    appendEvent(
      eventFile,
      createEvent("info", "resume", "Recovered distributed product folders from shop root directory.", current.taskId)
    );
  }

  if (
    startIndex >= allSteps.indexOf("main_images_generated") &&
    (!current.sellingPointArtifact?.sellingPointText || !current.scenePlanArtifact?.wordFiles?.length) &&
    !(startIndex >= publishStepIndex && current.shopDistributionArtifact?.distributedFolders?.length)
  ) {
    const recovered = recoverArtifactsFromWordFiles({
      runtimeDir,
      taskId: current.taskId,
      feishuProductDataFile,
      sourceImagePath: current.sourceImagePath
    });
    current = {
      ...current,
      sellingPointArtifact: current.sellingPointArtifact || recovered.sellingPointArtifact,
      scenePlanArtifact: current.scenePlanArtifact || recovered.scenePlanArtifact,
      feishuProductRecord: current.feishuProductRecord || recovered.feishuProductRecord,
      lastUpdatedAt: new Date().toISOString(),
      notes: [...current.notes, "Recovered selling points and poster prompts from saved Word files."]
    };
    appendEvent(
      eventFile,
      createEvent("info", "resume", "Recovered selling points and poster prompts from saved Word files.", current.taskId)
    );
  }

  for (const step of allSteps.slice(startIndex, endIndex + 1)) {
    try {
      assertNotPaused(pauseSignalFile, current.taskId, step);
      const operationManual = readOperationManual(step);
      if (operationManual) {
        const now = new Date().toISOString();
        const key = `${step}:${operationManual.filePath}`;
        const existing = manualReadMap.get(key);
        manualReadMap.set(key, {
          step,
          filePath: operationManual.filePath,
          readCount: (existing?.readCount || 0) + 1,
          firstReadAt: existing?.firstReadAt || now,
          lastReadAt: now
        });
        appendEvent(
          eventFile,
          createEvent("info", step, `Loaded operation manual: ${operationManual.filePath}`, current.taskId)
        );
        current = {
          ...current,
          lastUpdatedAt: new Date().toISOString(),
          notes: [...current.notes, `Loaded operation manual before ${step}: ${operationManual.filePath}`]
        };
      }

    if (step === "selling_points_loaded") {
      if (!feishuProductDataFile) {
        throw new Error("Selling points must come from Feishu product data. Configure feishuProductDataFile before running auto-listing.");
      }
      appendEvent(eventFile, createEvent("info", step, "Loading selling points from Feishu product data.", current.taskId));
      const feishuRuntimeRecord = loadFeishuProductRuntimeRecord({
        productDataFile: feishuProductDataFile,
        sourceImagePath: current.sourceImagePath,
        runtimeDir,
        taskId: current.taskId,
        sourceCorrection,
        lockedBatchFingerprint: feishuBatchFingerprint
      });
      current = {
        ...current,
        status: step,
        sellingPointArtifact: feishuRuntimeRecord.sellingPointArtifact,
        feishuProductRecord: feishuRuntimeRecord.record,
        lastUpdatedAt: new Date().toISOString(),
        notes: [
          ...current.notes,
          `Feishu product data loaded: record=${feishuRuntimeRecord.record.recordId}; spu=${feishuRuntimeRecord.record.spu}; category=${getProductCategoryPlan(feishuRuntimeRecord.record.productCategory).category}.`
        ]
      };
      appendEvent(
        eventFile,
        createEvent(
          "info",
          step,
          `Feishu selling points loaded for record=${feishuRuntimeRecord.record.recordId}.`,
          current.taskId
        )
      );
      markProgress();
      continue;
    }

    if (step === "poster_prompts_generated") {
      if (!current.sellingPointArtifact?.sellingPointText) {
        throw new Error("Poster prompt generation requires selling points.");
      }
      appendEvent(eventFile, createEvent("info", step, "Starting poster prompt generation.", current.taskId));
      assertNotPaused(pauseSignalFile, current.taskId, step);
      const promptCount = getProductCategoryPlan(current.feishuProductRecord?.productCategory).promptCount;
      const scenePlanArtifact = await generatePosterScenesWithLocalQwen({
        webTeaching: !simulateOnly,
        batch: feishuBatchFingerprint, record: current.feishuProductRecord?.recordId,
        runtimeDir,
        taskId: current.taskId,
        sellingPointText: current.sellingPointArtifact.sellingPointText,
        userCognitionName: current.sellingPointArtifact.userCognitionName,
        brandedGenericName: current.sellingPointArtifact.brandedGenericName,
        genericName: current.feishuProductRecord?.genericName,
        promptCount,
        simulateOnly
      });
      scenePlanArtifact.wordFiles = writeScenePromptWordFiles({
        mainImageWorkDir: path.join(runtimeDir, "tasks", current.taskId, "poster-word-files"),
        sellingPointText: current.sellingPointArtifact.sellingPointText,
        prompts: scenePlanArtifact.prompts,
        promptCount
      });
      current = {
        ...current,
        status: step,
        scenePlanArtifact,
        lastUpdatedAt: new Date().toISOString(),
        notes: [
          ...current.notes,
          `Local Qwen generated ${scenePlanArtifact.prompts.length} bounded scene paragraph(s).`,
          `Scene prompt Word files generated: ${scenePlanArtifact.wordFiles?.length || 0}.`
        ]
      };
      appendEvent(
        eventFile,
        createEvent(
          "info",
          step,
          `Poster scenes ready: promptCount=${scenePlanArtifact.prompts.length}; wordFiles=${scenePlanArtifact.wordFiles?.length || 0}; model=${scenePlanArtifact.plannerModel || "unknown"}`,
          current.taskId
        )
      );
      markProgress();
      continue;
    }

    if (step === "main_images_generated") {
      if (!current.sellingPointArtifact?.sellingPointText || !current.scenePlanArtifact?.prompts?.length) {
        throw new Error("Main image generation requires selling points and poster prompts.");
      }
      const productPlan = getProductCategoryPlan(current.feishuProductRecord?.productCategory);
      try {
        validateScenePlanArtifact({
          prompts: current.scenePlanArtifact.prompts.slice(0, productPlan.promptCount),
          promptCount: productPlan.promptCount,
          plannerModel: current.scenePlanArtifact.plannerModel,
          plannerVersion: current.scenePlanArtifact.plannerVersion,
          sellingPointDigest: current.scenePlanArtifact.sellingPointDigest,
          expectedSellingPointDigest: digestMainImagePromptSource(current.sellingPointArtifact.sellingPointText)
        });
      } catch (error) {
        appendEvent(
          eventFile,
          createEvent(
            "info",
            "poster_prompts_generated",
            `Saved local-Qwen scenes do not match current product; regenerating before image generation. ${
              error instanceof Error ? error.message : String(error)
            }`,
            current.taskId
          )
        );
        const regeneratedScenePlanArtifact = await generatePosterScenesWithLocalQwen({
          webTeaching: !simulateOnly,
          batch: feishuBatchFingerprint, record: current.feishuProductRecord?.recordId,
          runtimeDir,
          taskId: current.taskId,
          sellingPointText: current.sellingPointArtifact.sellingPointText,
          userCognitionName: current.sellingPointArtifact.userCognitionName,
          brandedGenericName: current.sellingPointArtifact.brandedGenericName,
          genericName: current.feishuProductRecord?.genericName,
          promptCount: productPlan.promptCount,
          simulateOnly
        });
        regeneratedScenePlanArtifact.wordFiles = writeScenePromptWordFiles({
          mainImageWorkDir: path.join(runtimeDir, "tasks", current.taskId, "poster-word-files"),
          sellingPointText: current.sellingPointArtifact.sellingPointText,
          prompts: regeneratedScenePlanArtifact.prompts,
          promptCount: productPlan.promptCount
        });
        current = {
          ...current,
          status: "poster_prompts_generated",
          scenePlanArtifact: regeneratedScenePlanArtifact,
          lastUpdatedAt: new Date().toISOString(),
          notes: [...current.notes, "Regenerated local-Qwen scenes after current-product validation rejected saved scenes."]
        };
        markProgress();
      }
      appendEvent(eventFile, createEvent("info", step, "Starting main image generation.", current.taskId));
      assertNotPaused(pauseSignalFile, current.taskId, step);
      let mainImageArtifact;
      for (let sourceRevisionAttempt = 0; ; sourceRevisionAttempt += 1) {
        const currentSellingPointText = current.sellingPointArtifact!.sellingPointText;
        const currentSellingPointDigest = digestMainImagePromptSource(currentSellingPointText);
        if (current.scenePlanArtifact?.sellingPointDigest !== currentSellingPointDigest) {
          throw new Error("Local-Qwen scene-plan lineage does not match the current Feishu selling-point revision.");
        }
        try {
          mainImageArtifact = await generateMainImageAssets({
            runtimeDir,
            taskId: current.taskId,
            shopRootDir,
            sourceImagePath: current.sourceImagePath,
            sellingPointText: currentSellingPointText,
            brandedGenericName: current.sellingPointArtifact!.brandedGenericName,
            brand: current.feishuProductRecord?.brand || "",
            wordFiles: current.scenePlanArtifact!.wordFiles || [],
            scenePrompts: current.scenePlanArtifact!.prompts || [],
            sceneCaseId: current.scenePlanArtifact!.caseId,
            feishuPromptRevisionVerified: Boolean(
              current.mainImagePromptRevisions?.length &&
              current.mainImagePromptRevisions.at(-1)?.sellingPointDigest === currentSellingPointDigest
            ),
            imageGenerationProvider,
            imageGenerationConfigFile,
            mainImageExpectedCount,
            mainImageCountStrategy,
            promptCount: productPlan.promptCount,
            shopCodes: productPlan.shopCodes,
            imagesPerShop: productPlan.imagesPerShop,
            feishuRecordId: current.feishuProductRecord?.recordId,
            feishuBatchFingerprint,
            paidImageSubmissionLedgerDir,
            archiveMainImageDir,
            enforceVisualQuality: true,
            simulateOnly,
            onProgress: (message) => {
              appendEvent(eventFile, createEvent("info", step, message, current.taskId));
              current = recordTaskProgress(current, step, message);
              markProgress();
            }
          });
          break;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!/feishu_source_reselection_required/.test(message) || sourceRevisionAttempt >= 4 || !current.feishuProductRecord) {
            throw error;
          }
          const nextSellingPointText = selectNextFeishuMainImageSellingPointText({
            headlineCandidateText: current.feishuProductRecord.mainImageHeadlineCandidateText,
            subtitleCandidateText: current.feishuProductRecord.mainImageSubtitleCandidateText,
            sellingPointCandidateText: current.feishuProductRecord.mainImageSellingPointCandidateText,
            currentSellingPointText,
            previouslyUsedSellingPointTexts: (current.mainImagePromptRevisions || []).flatMap((revision) => [
              revision.previousSellingPointText,
              revision.sellingPointText
            ])
          });
          const revision = createMainImagePromptRevision({
            previousSellingPointText: currentSellingPointText,
            sellingPointText: nextSellingPointText
          });
          fs.writeFileSync(current.sellingPointArtifact!.rawFile, `${nextSellingPointText}\n`, "utf8");
          const nextScenePlanArtifact = await generatePosterScenesWithLocalQwen({
            webTeaching: !simulateOnly,
            batch: feishuBatchFingerprint, record: current.feishuProductRecord?.recordId,
            runtimeDir,
            taskId: current.taskId,
            sellingPointText: nextSellingPointText,
            userCognitionName: current.sellingPointArtifact!.userCognitionName,
            brandedGenericName: current.sellingPointArtifact!.brandedGenericName,
            genericName: current.feishuProductRecord.genericName,
            promptCount: productPlan.promptCount,
            simulateOnly
          });
          nextScenePlanArtifact.wordFiles = writeScenePromptWordFiles({
            mainImageWorkDir: path.join(runtimeDir, "tasks", current.taskId, "poster-word-files"),
            sellingPointText: nextSellingPointText,
            prompts: nextScenePlanArtifact.prompts,
            promptCount: productPlan.promptCount
          });
          if (nextScenePlanArtifact.sellingPointDigest !== revision.sellingPointDigest) {
            throw new Error("Regenerated local-Qwen scene plan did not bind to the new Feishu source revision.");
          }
          current = {
            ...current,
            sellingPointArtifact: {
              ...current.sellingPointArtifact!,
              sellingPointText: nextSellingPointText,
              segments: nextSellingPointText.split("，").filter(Boolean),
              capturedAt: revision.createdAt
            },
            feishuProductRecord: { ...current.feishuProductRecord, sellingPointText: nextSellingPointText },
            scenePlanArtifact: nextScenePlanArtifact,
            mainImagePromptRevisions: [...(current.mainImagePromptRevisions || []), revision],
            lastUpdatedAt: new Date().toISOString(),
            notes: [...current.notes, `Provider policy rejection replaced Feishu source selection and regenerated local-Qwen/Word artifacts as ${revision.revisionId}.`]
          };
          atomicWriteJson(path.join(runtimeDir, "tasks", current.taskId, "main-image-prompt-revisions.json"), current.mainImagePromptRevisions);
          appendEvent(eventFile, createEvent("info", "poster_prompts_generated", `Regenerated local-Qwen scenes from Feishu source revision ${revision.revisionId}; stale scenes were not reused.`, current.taskId));
          markProgress();
        }
      }
      if (!mainImageArtifact) throw new Error("Main image generation produced no artifact after prompt revision handling.");
      current = {
        ...current,
        status: step,
        mainImageArtifact,
        lastUpdatedAt: new Date().toISOString(),
        notes: [...current.notes, `Main image generation produced ${mainImageArtifact.generatedFiles.length} file(s).`]
      };
      assertMainImageCompletionGate({
        task: current,
        expectedPromptCount: productPlan.promptCount,
        expectedImagesPerPrompt: mainImageExpectedCount,
        simulateOnly
      });
      appendEvent(
        eventFile,
        createEvent("info", step, `Main images ready: ${mainImageArtifact.generatedFiles.length} file(s).`, current.taskId)
      );
      markProgress();
      continue;
    }

    if (step === "product_folders_built") {
      if (!current.mainImageArtifact?.generatedFiles?.length) {
        throw new Error("Product folder step requires generated main image files.");
      }
      const productPlan = getProductCategoryPlan(current.feishuProductRecord?.productCategory);
      assertMainImageCompletionGate({
        task: current,
        expectedPromptCount: productPlan.promptCount,
        expectedImagesPerPrompt: mainImageExpectedCount,
        simulateOnly
      });
      current = {
        ...current,
        status: step,
        generatedProductFolders: current.mainImageArtifact.generatedFiles.map((item) => item.productFolder),
        lastUpdatedAt: new Date().toISOString(),
        notes: [...current.notes, `Built ${current.mainImageArtifact.generatedFiles.length} product folder(s).`]
      };
      appendEvent(
        eventFile,
        createEvent("info", step, `Product folders ready: ${current.generatedProductFolders.join(" | ")}`, current.taskId)
      );
      markProgress();
      continue;
    }

    if (step === "titles_generated") {
      if (!current.sellingPointArtifact?.sellingPointText) {
        throw new Error("Title generation requires Feishu product context.");
      }
      assertNotPaused(pauseSignalFile, current.taskId, step);
      const effectiveTitleCount = getProductCategoryPlan(current.feishuProductRecord?.productCategory).titleCount || titleCount;
      if (!simulateOnly) {
        assertTitleDistributionTargets(current.generatedProductFolders, effectiveTitleCount);
      }
      const titleSheetArtifact = await generateTitleSheets({
        titleDir,
        sourceImagePath: current.sourceImagePath,
        sellingPointText: current.sellingPointArtifact.sellingPointText,
        titleKeywordText: current.feishuProductRecord?.titleKeywordText,
        fixedSuffixText: current.feishuProductRecord?.titleSuffixText,
        productPriceText: current.feishuProductRecord?.productPriceText,
        brand: current.feishuProductRecord?.brand,
        userCognitionName: current.feishuProductRecord?.userCognitionName,
        genericName: current.feishuProductRecord?.genericName,
        productCategory: current.feishuProductRecord?.productCategory,
        titleCount: effectiveTitleCount,
        simulateOnly,
        runtimeDir: path.join(runtimeDir, "tasks", current.taskId)
      });
      current = {
        ...current,
        status: step,
        titleSheetArtifact,
        lastUpdatedAt: new Date().toISOString(),
        notes: [...current.notes, `Generated ${titleSheetArtifact.generatedFiles.length} title workbook(s).`]
      };
      appendEvent(
        eventFile,
        createEvent("info", step, `Title workbooks generated: ${titleSheetArtifact.generatedFiles.length}`, current.taskId)
      );
      markProgress();
      continue;
    }

    if (step === "titles_distributed") {
      if (!current.titleSheetArtifact?.generatedFiles?.length || !current.generatedProductFolders.length) {
        throw new Error("Title distribution requires generated title sheets and product folders.");
      }
      const distributedArtifact = distributeTitleSheets(
        current.generatedProductFolders,
        current.titleSheetArtifact.generatedFiles,
        simulateOnly
      );
      current = {
        ...current,
        status: step,
        titleSheetArtifact: distributedArtifact,
        lastUpdatedAt: new Date().toISOString(),
        notes: [
          ...current.notes,
          `Distributed ${distributedArtifact.generatedFiles.filter((item) => item.distributedTo).length} title workbook(s).`
        ]
      };
      appendEvent(
        eventFile,
        createEvent(
          "info",
          step,
          `Title workbooks distributed: ${distributedArtifact.generatedFiles.filter((item) => item.distributedTo).length}`,
          current.taskId
        )
      );
      markProgress();
      continue;
    }

    if (step === "metadata_enriched") {
      if (!current.titleSheetArtifact?.generatedFiles?.length || !current.sellingPointArtifact?.sellingPointText) {
        throw new Error("Metadata enrichment requires distributed title sheets and Feishu product context.");
      }
      const distributedWorkbookFiles = current.titleSheetArtifact.generatedFiles
        .filter((item) => item.distributedTo)
        .map((item) => path.join(item.distributedTo || "", path.basename(item.workbookFile)));
      const metadataArtifact = enrichDistributedTitleSheets({
        productName: current.feishuProductRecord?.userCognitionName || current.sellingPointArtifact.brandedGenericName,
        metadata: {
          shortTitle: current.feishuProductRecord?.shortTitle || "",
          brand: current.feishuProductRecord?.brand || "",
          spu: current.feishuProductRecord?.spu || ""
        },
        distributedWorkbookFiles,
        simulateOnly
      });
      current = {
        ...current,
        status: step,
        metadataArtifact,
        lastUpdatedAt: new Date().toISOString(),
        notes: [...current.notes, `Metadata enriched for ${metadataArtifact.updatedWorkbookFiles.length} workbook(s).`]
      };
      appendEvent(
        eventFile,
        createEvent("info", step, `Metadata ready: brand=${metadataArtifact.brand}, spu=${metadataArtifact.spu}`, current.taskId)
      );
      markProgress();
      continue;
    }

    if (step === "qualifications_attached") {
      if (!current.generatedProductFolders.length || !current.sellingPointArtifact?.sellingPointText) {
        throw new Error("Qualification attachment requires product folders and Feishu product context.");
      }
      const qualificationArtifact = attachQualificationFiles({
        qualificationDir,
        productFolders: current.generatedProductFolders,
        sellingPointText: current.sellingPointArtifact.sellingPointText,
        productName: current.feishuProductRecord?.userCognitionName || current.sellingPointArtifact.brandedGenericName,
        sourceFiles: [
          ...(current.feishuProductRecord?.qualificationImages || []),
          ...(current.feishuProductRecord?.detailExpansionImages || [])
        ]
          .map((item) => item.localFile || "")
          .filter(Boolean),
        simulateOnly
      });
      current = {
        ...current,
        status: step,
        qualificationArtifact,
        lastUpdatedAt: new Date().toISOString(),
        notes: [...current.notes, `Qualification files attached: ${qualificationArtifact.copiedFiles.length}.`]
      };
      appendEvent(
        eventFile,
        createEvent("info", step, `Qualification files copied: ${qualificationArtifact.copiedFiles.length}`, current.taskId)
      );
      markProgress();
      continue;
    }

    if (step === "shop_distributed") {
      if (!current.generatedProductFolders.length) {
        throw new Error("Shop distribution requires product folders.");
      }
      const shopDistributionArtifact = distributeProductFoldersToShops({
        shopRootDir,
        productFolders: current.generatedProductFolders,
        simulateOnly
      });
      current = {
        ...current,
        status: step,
        shopDistributionArtifact,
        lastUpdatedAt: new Date().toISOString(),
        notes: [...current.notes, `Shop distribution completed: ${shopDistributionArtifact.distributedFolders.length} folder(s).`]
      };
      appendEvent(
        eventFile,
        createEvent("info", step, `Shop folders ready: ${shopDistributionArtifact.distributedFolders.length}`, current.taskId)
      );
      markProgress();
      continue;
    }

    if (step === "published") {
      if (!current.shopDistributionArtifact?.distributedFolders?.length) {
        throw new Error("Publish step requires distributed shop folders.");
      }
      const distributedFolders = current.shopDistributionArtifact.distributedFolders;
      assertNotPaused(pauseSignalFile, current.taskId, step);
      if (!simulateOnly) {
        const publishMainImageArtifact =
          current.mainImageArtifact ||
          recoverMainImageArtifactForPublish({
            taskRuntimeDir: path.join(runtimeDir, "tasks", current.taskId),
            distributedFolders,
            imagesPerPrompt: mainImageExpectedCount
          });
        const repaired = await repairMainImageArtifactShapes({
          artifact: publishMainImageArtifact,
          evidenceDir: path.join(runtimeDir, "tasks", current.taskId, "main-image-shape-evidence"),
          onProgress: (message) => {
            appendEvent(eventFile, createEvent("info", step, message, current.taskId));
            current = recordTaskProgress(current, step, message);
            markProgress();
          }
        });
        if (repaired.artifact.sceneImageSet) {
          for (const image of repaired.artifact.generatedFiles) {
            // Hash the actual post-repair file. Missing or changed bytes must not get market credit.
            try { image.publishImageDigest = sha256File(image.imageFile); }
            catch { delete image.publishImageDigest; }
          }
        }
        current = {
          ...current,
          mainImageArtifact: repaired.artifact,
          lastUpdatedAt: new Date().toISOString(),
          notes:
            repaired.normalizedFileCount > 0
              ? [...current.notes, `Normalized ${repaired.normalizedFileCount} legacy main image file(s) before publish.`]
              : current.notes
        };
      }
      assertPublishMainImageSubsetGate({
        task: current,
        expectedProductFolders: distributedFolders,
        simulateOnly
      });
      const currentProductIdentity = buildPublishProductIdentity(current, feishuBatchFingerprint);
      const currentPublishArtifact = await publishDistributedProducts({
        runtimeDir,
        distributedFolders,
        productIdentity: currentProductIdentity,
        feishuProductRecord: current.feishuProductRecord,
        productListPreflightMode,
        simulateOnly,
        assertNotPaused: () => assertNotPaused(pauseSignalFile, current.taskId, step),
        onProgress: (message) => {
          appendEvent(eventFile, createEvent("info", step, message, current.taskId));
          current = recordTaskProgress(current, step, message);
          markProgress();
        }
      });
      const publishArtifact = mergePublishArtifactWithSafeManifest({
        artifact: currentPublishArtifact,
        manifestEntries: loadPublishManifest(runtimeDir).entries,
        identity: currentProductIdentity
      });
      current = {
        ...current,
        status: step,
        publishArtifact,
        lastUpdatedAt: new Date().toISOString(),
        notes: [...current.notes, `Publish completed for ${publishArtifact.results.length} product folder(s).`]
      };
      appendEvent(
        eventFile,
        createEvent("info", step, `Publish results ready: ${publishArtifact.results.length}`, current.taskId)
      );
      markProgress();
      const blockingPublishResult = selectLatestBlockingPublishResult(publishArtifact.results);
      if (blockingPublishResult) {
        throw new Error(`Publish failed for ${blockingPublishResult.productFolder}: ${blockingPublishResult.message}`);
      }
      continue;
    }

    if (step === "cleaned") {
      assertNotPaused(pauseSignalFile, current.taskId, step);
      const publishManifest = loadPublishManifest(runtimeDir);
      const productIdentity = buildPublishProductIdentity(current, feishuBatchFingerprint);
      if (
        !hasCompleteProductPublishCoverage({
          task: current,
          publishManifestEntries: publishManifest.entries,
          productIdentity
        })
      ) {
        const cleanupArtifact = { removedPaths: [], simulated: simulateOnly };
        current = {
          ...current,
          status: step,
          cleanupArtifact,
          lastUpdatedAt: new Date().toISOString(),
          notes: [...current.notes, "Cleanup deferred until every planned publish target has safe manifest coverage."]
        };
        appendEvent(
          eventFile,
          createEvent("info", step, "Cleanup deferred: planned publish targets remain pending.", current.taskId)
        );
        markProgress();
        continue;
      }
      const categoryPlan = getProductCategoryPlan(current.feishuProductRecord?.productCategory);
      const taskRuntimeDir = path.join(runtimeDir, "tasks", current.taskId);
      const publishRuntimeDirs = resolvePublishRuntimeDirsForCleanup({
        publishResults: current.publishArtifact?.results || []
      });
      const archivedFiles = archiveUnwatermarkedMainImages({
        mainImageArtifact: current.mainImageArtifact,
        productName: resolveArchiveProductName({
          shortTitle: current.feishuProductRecord?.shortTitle,
          userCognitionName: current.feishuProductRecord?.userCognitionName || current.sellingPointArtifact?.userCognitionName,
          fallbackName: current.sourceImageName
        }),
        archiveRootDir: archiveMainImageDir,
        rawImageSearchDir: taskRuntimeDir,
        expectedImageCount: categoryPlan.titleCount,
        simulateOnly
      });
      if (!simulateOnly && archivedFiles.length !== categoryPlan.titleCount) {
        throw new Error(
          `Archive guard failed for ${current.sourceImageName}: expected ${categoryPlan.titleCount} unwatermarked main image(s) for ${categoryPlan.category}, got ${archivedFiles.length}. Cleanup was not started.`
        );
      }
      const sourceAssetFiles = [
        ...(current.feishuProductRecord?.whiteBackgroundImages || []).map((item) => item.localFile || ""),
        ...(current.feishuProductRecord?.qualificationImages || []).map((item) => item.localFile || ""),
        ...(current.feishuProductRecord?.detailExpansionImages || []).map((item) => item.localFile || "")
      ].filter(Boolean);
      const currentAssetSet = new Set(sourceAssetFiles.map((file) => path.resolve(file)));
      const cleanupArtifact = cleanupAfterPublish({
        distributedFolders: current.shopDistributionArtifact?.distributedFolders || [],
        titleWorkbookFiles: current.titleSheetArtifact?.generatedFiles.map((item) => item.workbookFile) || [],
        wordFiles: current.scenePlanArtifact?.wordFiles || [],
        sourceImagePath: current.sourceImagePath,
        sourceAssetFiles,
        taskRuntimeDir,
        publishRuntimeDirs,
        feishuImageDir: path.dirname(current.sourceImagePath),
        qualificationDir,
        shopRootDir,
        autoListingInputDir: path.dirname(path.dirname(current.sourceImagePath)),
        titleDir,
        mainImageWorkDir: mainImageWorkDir,
        protectedAssetFiles: protectedCleanupAssetFiles.filter((file) => !currentAssetSet.has(path.resolve(file))),
        cleanupAfterPublish: cleanupAfterPublishEnabled,
        cleanupSourceImageAfterPublish,
        simulateOnly
      });
      cleanupArtifact.archivedFiles = archivedFiles;
      current = {
        ...current,
        status: step,
        cleanupArtifact,
        lastUpdatedAt: new Date().toISOString(),
        notes: [...current.notes, `Archived ${archivedFiles.length} unwatermarked main image(s).`, `Cleanup recorded for ${cleanupArtifact.removedPaths.length} path(s).`]
      };
      appendEvent(
        eventFile,
        createEvent("info", step, `Cleanup complete: ${cleanupArtifact.removedPaths.length}`, current.taskId)
      );
      markProgress();
      continue;
    }

    const message = step === "done" ? "Task chain completed." : `Step recorded for ${step}.`;
    appendEvent(eventFile, createEvent("info", step, message, current.taskId));
    current = {
      ...current,
      status: step,
      lastUpdatedAt: new Date().toISOString(),
      finishedAt: step === "done" ? new Date().toISOString() : current.finishedAt,
      notes: [...current.notes, message]
    };
    markProgress();
    } catch (error) {
      if (error instanceof AutoListingPausedError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new AutoListingStepError(step, message, error);
    }
  }
  return current;
}

export async function runAutoListingJob(jobFile: AutoListingJobFile): Promise<AutoListingRunResult> {
  assertRuleTextIntegrity();
  const resolved = resolveAutoListingJob(jobFile);
  const run = () => runResolvedListing(resolved);
  return resolved.input.simulateOnly ? run() : foreground(library, run);
}

async function runResolvedListing(resolved: ReturnType<typeof resolveAutoListingJob>): Promise<AutoListingRunResult> {
  const runId = path.basename(resolved.runtimeDir);
  const startedAt = new Date().toISOString();
  const logFile = path.join(resolved.runtimeDir, "logs", "run.log");
  const lockedFeishuProductRecords = loadFeishuProductRecords(resolved.input.feishuProductDataFile);
  const feishuBatchFingerprint = buildFeishuBatchFingerprint(lockedFeishuProductRecords);
  const businessRuleFingerprint = buildAutoListingBusinessRuleFingerprint();
  const feishuProductRecords = resolved.input.sourceCorrection
    ? lockedFeishuProductRecords.map((record) => record.recordId === resolved.input.sourceCorrection?.recordId
      ? applyVerifiedFeishuSourceCorrection(record, resolved.input.sourceCorrection, feishuBatchFingerprint) as typeof record
      : record)
    : lockedFeishuProductRecords;
  if (resolved.input.resumeSourceImagePath && !canResumeAutoListingArtifacts({
    currentBatchFingerprint: feishuBatchFingerprint,
    resumeBatchFingerprint: resolved.input.feishuBatchFingerprint,
    currentBusinessRuleFingerprint: businessRuleFingerprint,
    resumeBusinessRuleFingerprint: resolved.input.businessRuleFingerprint
  })) {
    throw new Error("Resume job batch or business-rule fingerprint is missing or does not match current rules.");
  }
  commitMainImageCopySelectionsForBatch({
    batchFingerprint: feishuBatchFingerprint,
    records: lockedFeishuProductRecords
  });
  const discoveredImages =
    resolved.input.resumeSourceImagePath
      ? [resolved.input.resumeSourceImagePath]
      : resolvePendingFeishuProductSourceImagesFromRecords({
          records: feishuProductRecords,
          processedImages: readProcessedImages(resolved.processedImageManifest, feishuBatchFingerprint),
          maxImagesPerRun: resolved.input.maxImagesPerRun
        });
  const resumeFilteredDiscoveredImages = filterResumeSourceImage(discoveredImages, resolved.input.resumeSourceImagePath);
  const effectiveImages = resumeFilteredDiscoveredImages;

  const result: AutoListingRunResult = {
    ok: false,
    runId,
    feishuBatchFingerprint,
    businessRuleFingerprint,
    startedAt,
    finishedAt: startedAt,
    runtimeDir: resolved.runtimeDir,
    artifacts: {
      resultFile: resolved.resultFile,
      stateFile: resolved.stateFile,
      eventFile: resolved.eventFile,
      manualsReadFile: resolved.manualsReadFile,
      processedImageManifest: resolved.processedImageManifest,
      preflightFile: resolved.preflightFile,
      pauseSignalFile: resolved.pauseSignalFile
    },
    discoveredImages: effectiveImages,
    tasks: [],
    manualsRead: []
  };

  const state: AutoListingRunState = {
    ...applyResumeTaskId(createRunState(runId, effectiveImages), resolved.input.resumeTaskId),
    feishuBatchFingerprint,
    businessRuleFingerprint
  };
  result.tasks = state.tasks;
  const manualReadMap = new Map<string, ManualReadRecord>();

  setLogFile(logFile);

  try {
    const preflight = buildAutoListingPreflightSummary(resolved);
    writeJson(resolved.preflightFile, preflight);
    if (preflight.errors.length > 0) {
      throw new Error(`Auto-listing preflight failed: ${preflight.errors.join(" ")}`);
    }

    const currentBatchPaidLedgerExists = Boolean(
      feishuBatchFingerprint && fs.existsSync(paidImageBatchLedgerDir(resolved.input.paidImageSubmissionLedgerDir, feishuBatchFingerprint))
    );
    const shouldCleanupStaleRunHistory =
      !resolved.input.simulateOnly &&
      resolved.input.cleanupAfterPublish &&
      !currentBatchPaidLedgerExists &&
      !resolved.input.resumeSourceImagePath &&
      resolved.input.startStep === "source_images_discovered";
    const staleRunHistoryCleanup = cleanupStaleRunHistory({
      runtimeRootDir: path.dirname(resolved.runtimeDir),
      activeRuntimeDir: resolved.runtimeDir,
      cleanupAfterPublish: shouldCleanupStaleRunHistory,
      simulateOnly: resolved.input.simulateOnly
    });
    if (staleRunHistoryCleanup.removedPaths.length > 0) {
      appendEvent(
        resolved.eventFile,
        createEvent("info", "pre_run_cleanup", `Cleared ${staleRunHistoryCleanup.removedPaths.length} stale run history dir(s).`)
      );
      logInfo(`pre-run cleanup removed ${staleRunHistoryCleanup.removedPaths.length} stale run history dir(s)`);
    }

    const preRunRemoved = prepareTestRunOutputs({
      runtimeDir: resolved.runtimeDir,
      mainImageWorkDir: resolved.input.mainImageWorkDir,
      titleDir: resolved.input.titleDir,
      shopRootDir: resolved.input.shopRootDir,
      enabled: resolved.input.clearTestOutputsBeforeRun && !currentBatchPaidLedgerExists,
      simulateOnly: resolved.input.simulateOnly
    });

    if (preRunRemoved.length > 0) {
      appendEvent(
        resolved.eventFile,
        createEvent("info", "pre_run_cleanup", `Cleared ${preRunRemoved.length} stale test output path(s).`)
      );
      logInfo(`pre-run cleanup removed ${preRunRemoved.length} path(s)`);
    }

    writeJson(
      resolved.manualsReadFile,
      {
        runId,
        updatedAt: new Date().toISOString(),
        manuals: manualReadSummary(manualReadMap)
      }
    );

    persistState(resolved.stateFile, state);
    appendEvent(
      resolved.eventFile,
      createEvent(
        "info",
        "run_started",
        `Discovered ${effectiveImages.length} image(s) for this run. simulateOnly=${String(resolved.input.simulateOnly)}`
      )
    );
    logInfo(`auto-listing run started: ${runId}`);

    if (effectiveImages.length === 0) {
      const completed = markRunCompleted(state);
      persistState(resolved.stateFile, completed);
      result.ok = true;
      result.finishedAt = new Date().toISOString();
      writeJson(resolved.resultFile, result);
      logInfo("no pending images found");
      return result;
    }

    if (resumeFilteredDiscoveredImages.length === 0 && effectiveImages.length > 0) {
      appendEvent(
        resolved.eventFile,
        createEvent(
          "info",
          "resume",
          `No pending images found; reusing ${effectiveImages.length} existing image(s) for startStep=${resolved.input.startStep}.`
        )
      );
      logInfo(`reusing existing image(s) for resumed run: ${effectiveImages.join(" | ")}`);
    }

    if (
      shouldPreflightDoudianPublishSession({
        simulateOnly: resolved.input.simulateOnly,
        startStep: resolved.input.startStep,
        endStep: resolved.input.endStep
      })
    ) {
      appendEvent(
        resolved.eventFile,
        createEvent("info", "preflight", "Checking Doudian login preflight before paid image generation.")
      );
      logInfo("checking Doudian login preflight before paid image generation");
      await assertDoudianPublishSessionReady({
        runtimeDir: path.join(resolved.runtimeDir, "preflight"),
        label: "doudian-publish-session-preflight",
        timeoutMs: 30000
      });
      appendEvent(
        resolved.eventFile,
        createEvent("info", "preflight", "Doudian login preflight is ready.")
      );
    }

    let workingState = state;
    const protectedCleanupAssetFiles = collectProtectedCleanupAssetFiles(resolved.input.feishuProductDataFile);
    for (const task of workingState.tasks) {
      workingState = {
        ...workingState,
        currentTaskId: task.taskId,
        lastUpdatedAt: new Date().toISOString()
      };
      persistState(resolved.stateFile, workingState);
      appendEvent(
        resolved.eventFile,
        createEvent("info", "task_started", `Starting task for ${task.sourceImageName}`, task.taskId)
      );

      try {
        assertNotPaused(resolved.pauseSignalFile, task.taskId, "task_started");
        const completedTask = await executeTaskChain(
          task,
          resolved.runtimeDir,
          resolved.input.mainImageWorkDir,
          resolved.input.titleDir,
          resolved.input.titleCount,
          resolved.input.qualificationDir,
          resolved.input.feishuProductDataFile,
          resolved.input.shopRootDir,
          resolved.input.imageGenerationProvider,
          resolved.input.imageGenerationConfigFile,
          resolved.input.mainImageExpectedCount,
          resolved.input.mainImageCountStrategy,
          resolved.input.cleanupAfterPublish,
          resolved.input.cleanupSourceImageAfterPublish,
          resolved.input.archiveMainImageDir,
          resolved.input.startStep,
          resolved.input.endStep,
          resolved.eventFile,
          resolved.pauseSignalFile,
          resolved.input.paidImageSubmissionLedgerDir,
          resolved.input.simulateOnly,
          feishuBatchFingerprint,
          resolved.input.resumeProductFolderNames,
          resolved.input.productListPreflightMode,
          protectedCleanupAssetFiles,
          manualReadMap,
          (updatedTask) => {
            workingState = {
              ...workingState,
              tasks: workingState.tasks.map((item) => (item.taskId === updatedTask.taskId ? updatedTask : item)),
              lastUpdatedAt: new Date().toISOString()
            };
            persistState(resolved.stateFile, workingState);
            writeJson(
              resolved.manualsReadFile,
              {
                runId,
                updatedAt: new Date().toISOString(),
                manuals: manualReadSummary(manualReadMap)
              }
            );
          },
          resolved.input.sourceCorrection
        );
        workingState = {
          ...workingState,
          tasks: workingState.tasks.map((item) => (item.taskId === task.taskId ? completedTask : item)),
          lastUpdatedAt: new Date().toISOString()
        };
        persistState(resolved.stateFile, workingState);
        const publishManifest = loadPublishManifest(resolved.runtimeDir);
        if (
          !resolved.input.simulateOnly &&
          isProductFullyProcessed({
            task: completedTask,
            publishManifestEntries: publishManifest.entries,
            productIdentity: buildPublishProductIdentity(completedTask, feishuBatchFingerprint)
          })
        ) {
          saveCompletedProductEvidence(completedProductEvidenceRoot(resolved.input.runtimeRootDir), {
            version: 1,
            batchFingerprint: feishuBatchFingerprint,
            businessRuleFingerprint: workingState.businessRuleFingerprint,
            recordId: completedTask.feishuProductRecord?.recordId || "",
            createdAt: new Date().toISOString(),
            task: completedTask,
            manifestEntries: publishManifest.entries.filter((entry) =>
              entry.targetIdentity?.batchFingerprint === feishuBatchFingerprint &&
              entry.targetIdentity?.recordId === completedTask.feishuProductRecord?.recordId &&
              entry.targetIdentity?.taskId === completedTask.taskId
            )
          });
          appendProcessedImages(resolved.processedImageManifest, [task.sourceImagePath], feishuBatchFingerprint);
          if (feishuBatchFingerprint && completedTask.feishuProductRecord?.recordId) {
            removePaidImageProductLedger(
              resolved.input.paidImageSubmissionLedgerDir,
              feishuBatchFingerprint,
              completedTask.feishuProductRecord.recordId
            );
          }
        }
        writeJson(
          resolved.manualsReadFile,
          {
            runId,
            updatedAt: new Date().toISOString(),
            manuals: manualReadSummary(manualReadMap)
          }
        );
        logInfo(`task completed: ${task.sourceImageName}`);
      } catch (error) {
        if (error instanceof AutoListingPausedError) {
          const pausedState = markRunPaused(workingState);
          persistState(resolved.stateFile, pausedState);
          appendEvent(
            resolved.eventFile,
            createEvent(
              "info",
              error.step || "pause",
              `Pause requested. State persisted; remove ${error.signalFile} before resuming.`,
              error.taskId
            )
          );
          result.ok = false;
          result.finishedAt = new Date().toISOString();
          result.tasks = pausedState.tasks;
          result.manualsRead = manualReadSummary(manualReadMap);
          result.error = {
            message: error.message
          };
          writeJson(
            resolved.manualsReadFile,
            {
              runId,
              updatedAt: new Date().toISOString(),
              manuals: result.manualsRead
            }
          );
          writeJson(resolved.resultFile, result);
          logInfo(`auto-listing paused: ${runId}`);
          return result;
        }
        const failedStep = error instanceof AutoListingStepError ? error.step : "task_execution";
        const message = error instanceof Error ? error.message : String(error);
        const latestTaskState = workingState.tasks.find((item) => item.taskId === task.taskId) || task;
        const failedTask = failTask(latestTaskState, failedStep, message);
        const taskError: AutoListingTaskError = {
          step: failedStep,
          message,
          capturedAt: failedTask.error?.capturedAt || new Date().toISOString()
        };
        workingState = markRunFailed(
          {
            ...workingState,
            tasks: workingState.tasks.map((item) => (item.taskId === task.taskId ? failedTask : item))
          },
          taskError
        );
        persistState(resolved.stateFile, workingState);
        writeJson(
          resolved.manualsReadFile,
          {
            runId,
            updatedAt: new Date().toISOString(),
            manuals: manualReadSummary(manualReadMap)
          }
        );
        appendEvent(resolved.eventFile, createEvent("error", "task_failed", message, task.taskId));
        logError(`task failed: ${task.sourceImageName} - ${message}`);
        result.tasks = workingState.tasks;
        result.manualsRead = manualReadSummary(manualReadMap);
        if (resolved.input.stopOnError) {
          throw error;
        }
      }
    }

    const failedTasks = workingState.tasks.filter((task) => task.status === "failed");
    if (failedTasks.length > 0) {
      const failedState = markRunFailed(workingState, {
        step: "run_completed_with_failed_tasks",
        message: `${failedTasks.length} task(s) failed before run completion.`,
        capturedAt: new Date().toISOString()
      });
      persistState(resolved.stateFile, failedState);
      result.ok = false;
      result.finishedAt = new Date().toISOString();
      result.tasks = failedState.tasks;
      result.manualsRead = manualReadSummary(manualReadMap);
      result.error = {
        message: `${failedTasks.length} task(s) failed.`
      };
      writeJson(
        resolved.manualsReadFile,
        {
          runId,
          updatedAt: new Date().toISOString(),
          manuals: result.manualsRead
        }
      );
      writeJson(resolved.resultFile, result);
      return result;
    }

    const completed = markRunCompleted(workingState);
    persistState(resolved.stateFile, completed);
    if (!resolved.input.simulateOnly && feishuBatchFingerprint && feishuProductRecords.length > 0) {
      const finalBatchProgress = summarizeFeishuBatchProgress({
        records: feishuProductRecords,
        processedImages: readProcessedImages(resolved.processedImageManifest, feishuBatchFingerprint)
      });
      if (finalBatchProgress.batchComplete) {
        removePaidImageBatchLedger(resolved.input.paidImageSubmissionLedgerDir, feishuBatchFingerprint);
      }
    }

    result.ok = true;
    result.finishedAt = new Date().toISOString();
    result.tasks = completed.tasks;
    result.manualsRead = manualReadSummary(manualReadMap);
    writeJson(
      resolved.manualsReadFile,
      {
        runId,
        updatedAt: new Date().toISOString(),
        manuals: result.manualsRead
      }
    );
    writeJson(resolved.resultFile, result);
    logInfo(`auto-listing run finished: ${runId}`);
    return result;
  } catch (error) {
    if (error instanceof AutoListingPausedError) {
      const paused = markRunPaused(state);
      persistState(resolved.stateFile, paused);
      appendEvent(
        resolved.eventFile,
        createEvent("info", error.step || "pause", `Pause requested. Remove ${error.signalFile} before resuming.`, error.taskId)
      );
      result.finishedAt = new Date().toISOString();
      result.tasks = paused.tasks;
      result.error = {
        message: error.message
      };
      writeJson(resolved.resultFile, result);
      return result;
    }
    result.finishedAt = new Date().toISOString();
    result.error = {
      message: error instanceof Error ? error.message : String(error)
    };
    result.manualsRead = manualReadSummary(manualReadMap);
    writeJson(
      resolved.manualsReadFile,
      {
        runId,
        updatedAt: new Date().toISOString(),
        manuals: result.manualsRead
      }
    );
    writeJson(resolved.resultFile, result);
    return result;
  } finally {
    setLogFile(undefined);
  }
}
