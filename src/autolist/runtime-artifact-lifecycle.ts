import { runHasMainImageRecoveryEvidence } from "./resume-artifacts.js";
import { randomUUID } from "node:crypto";
import { isManifestEntryAcceptedForBatchCompletion, loadPublishManifest } from "./publish-manifest.js";
import { readPublishAttemptState } from "./publish-attempt-state.js";
import fs from "node:fs";
import path from "node:path";

export class ListingBatchTransitionBlocked extends Error {}

interface RuntimeArtifactIdentity {
  feishuBatchFingerprint?: string;
  batchFingerprint?: string;
  businessRuleFingerprint?: string;
}

function readJson(filePath: string): RuntimeArtifactIdentity | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as RuntimeArtifactIdentity;
  } catch {
    return undefined;
  }
}

function readRuntimeArtifactIdentity(runtimeDir: string): {
  batchFingerprint?: string;
  businessRuleFingerprint?: string;
} {
  for (const fileName of ["result.json", "state.json"]) {
    const parsed = readJson(path.join(runtimeDir, fileName));
    const batchFingerprint = parsed?.feishuBatchFingerprint || parsed?.batchFingerprint;
    if (batchFingerprint) {
      return { batchFingerprint, businessRuleFingerprint: parsed?.businessRuleFingerprint };
    }
  }
  return {};
}

export function runHasUnsettledPublish(runDir: string): boolean {
  try {
    const manifest = loadPublishManifest(runDir);
    if (manifest.entries.some((entry) => entry.status === "published")) {
      const state = readJson(path.join(runDir, "state.json")) as { status?: string } | undefined;
      if (state?.status !== "completed") return true;
    }
    if (manifest.entries.some((entry) =>
      !isManifestEntryAcceptedForBatchCompletion(entry) &&
      entry.finalVerifyStatus !== "submit_rejected_confirmed"
    )) return true;
    const publishDir = path.join(runDir, "publish");
    if (!fs.existsSync(publishDir)) return false;
    return fs.readdirSync(publishDir, { withFileTypes: true }).some((entry) =>
      entry.isDirectory() &&
      readPublishAttemptState(path.join(publishDir, entry.name)) === "attempted_or_unknown" &&
      !manifest.entries.some((result) => result.runtimeKey === entry.name &&
        (isManifestEntryAcceptedForBatchCompletion(result) || result.finalVerifyStatus === "submit_rejected_confirmed"))
    );
  } catch {
    return true;
  }
}

export function archiveObsoleteRuntimeArtifacts(input: {
  runsDir: string;
  archiveRoot: string;
  ledgerRoot: string;
  currentBatchFingerprint: string;
  currentBusinessRuleFingerprint: string;
  replaceCurrentSource?: boolean;
}): string[] {
  const obsoleteRuns = fs.existsSync(input.runsDir)
    ? fs.readdirSync(input.runsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => {
        const dir = path.join(input.runsDir, entry.name);
        return { dir, ...readRuntimeArtifactIdentity(dir) };
      }).filter((run) => input.replaceCurrentSource || run.batchFingerprint !== input.currentBatchFingerprint ||
        run.businessRuleFingerprint !== input.currentBusinessRuleFingerprint)
    : [];
  const blockedRun = obsoleteRuns.find((run) => {
    if (runHasUnsettledPublish(run.dir)) return true;
    const state = readJson(path.join(run.dir, "state.json")) as { status?: string } | undefined;
    return state?.status !== "completed" && runHasMainImageRecoveryEvidence(run.dir);
  });
  if (blockedRun) {
    throw new ListingBatchTransitionBlocked(`切批暂停：旧运行 ${path.basename(blockedRun.dir)} 有未核清的生图或发布记录，已保留原断点。`);
  }
  if (fs.existsSync(input.ledgerRoot)) {
    const incompatibleBatches = new Set(obsoleteRuns.map((run) => run.batchFingerprint).filter(Boolean));
    const blockedLedger = fs.readdirSync(input.ledgerRoot, { withFileTypes: true }).find((entry) =>
      entry.isDirectory() && (
        input.replaceCurrentSource || !entry.name.startsWith(`${input.currentBatchFingerprint}-`) ||
        [...incompatibleBatches].some((batch) => entry.name.startsWith(`${batch}-`))
      )
    );
    if (blockedLedger) throw new ListingBatchTransitionBlocked("切批暂停：旧付费账本仍在，已保留原账本供对账。");
  }
  if (!obsoleteRuns.length) return [];

  const archiveDir = path.join(input.archiveRoot, `batch-transition-${randomUUID()}`);
  fs.mkdirSync(archiveDir, { recursive: true });
  return obsoleteRuns.map(({ dir }) => {
    const target = path.join(archiveDir, path.basename(dir));
    fs.renameSync(dir, target);
    return target;
  });
}

export function removeCompletedResumeJob(
  file: string,
  batch: { batchComplete: boolean; fingerprint: string }
): boolean {
  if (!batch.batchComplete || !batch.fingerprint ||
      path.basename(file) !== "auto-listing.job.mac-feishu-real.resume.generated.json") return false;
  const resume = readJson(file) as { input?: RuntimeArtifactIdentity } | undefined;
  if (resume?.input?.feishuBatchFingerprint !== batch.fingerprint) return false;
  fs.rmSync(file, { force: true });
  return true;
}
