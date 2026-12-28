import { removeCompletedResumeJob } from "../autolist/runtime-artifact-lifecycle.js";
import { promoteFeishuListingCandidate } from "../autolist/locked-feishu-cache.js";
import { doudianHoldIn, doudianHoldMessage } from "../browser/doudian-access-rules.js";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { summarizeFeishuBatchProgress } from "../autolist/audit-rules.js";
import {
  resolveDefaultRetryableChildFailureRecoveryAttempts,
  isAutoListingControllerProgressArtifactRelativePath,
  isRetryableExternalServiceAvailabilityFailure,
  resolveSupervisorRecoveryChildMode,
  selectLatestUnresolvedPublishAttemptEntry,
  resolveSupervisorRecoveryDelayMs,
  resolveExternalServiceProbePollMs,
  shouldProbeImageGenerationEndpointBeforeSupervisorRetry,
  shouldConsumeSupervisorRecoveryAttempt,
  shouldTerminateChildAfterTerminalResult,
  shouldContinueFullFlowAfterChildExit,
  shouldBlockFullFlowAfterSuccessfulChild,
  shouldContinueFeishuAfterBatchRefresh,
  shouldRecoverFullFlowAfterChildFailure,
  resolveAutoListingSupervisorBatchOwnership,
  type FullFlowContinuationReason
} from "../autolist/batch-continuation-rules.js";
import { isDoudianLoginRequiredFailure, resolveDoudianLoginRecoveryPollMs } from "../autolist/doudian-login-recovery-rules.js";
import { assertDoudianPublishSessionReady } from "../business/publish-from-spu.js";
import {
  resolvePaidImageChildWatchdogDecision,
  shouldRefreshProgressSeenAtForPaidImageWait
} from "../autolist/paid-image-wait-rules.js";
import {
  shouldRefreshFeishuAssetsToCandidateCache,
  shouldSupervisorSkipFeishuAssetsRefresh
} from "../autolist/feishu-refresh-rules.js";
import { buildFeishuBatchFingerprint } from "../autolist/feishu-batch-rules.js";
import { readProcessedImages } from "../autolist/file-batch.js";
import { findSharedFeishuWhiteBackgroundLocalFile, loadFeishuProductRecords } from "../autolist/feishu-products.js";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { cleanupStaleRunHistory } from "../autolist/cleanup.js";
import { removePaidImageBatchLedger } from "../autolist/paid-image-submission-ledger.js";
import { readPublishAttemptState, type PublishAttemptState } from "../autolist/publish-attempt-state.js";
import { isManifestEntryAcceptedForBatchCompletion } from "../autolist/publish-manifest.js";
import { evaluateImageGenerationEndpointProbe, formatImageGenerationTransportError } from "../autolist/image-generation-rules.js";
import {
  resolveControllerJobBatchTransition,
  type ControllerBatchTransitionEvidence
} from "../autolist/controller-job-ownership-rules.js";
import type { RunnerJob } from "./auto-listing-controller-contract.js";

type InitialMode = "resume" | "full";

interface AutoListingJobFile {
  resultFile?: string;
  input?: {
    feishuProductDataFile?: string;
    processedImageManifest?: string;
    paidImageSubmissionLedgerDir?: string;
    imageGenerationConfigFile?: string;
  };
}

interface LocalFeishuConfig {
  auth?: {
    appId?: string;
    appSecret?: string;
    tenantAccessToken?: string;
  };
}

interface TerminalResultFile {
  file: string;
  ok: boolean;
  status: string;
  mtimeMs: number;
}

const rootDir = process.cwd();
const fullRealJobFile = path.resolve(rootDir, "input/auto-listing.job.mac-feishu-real.json");
const resumeJobFile = path.resolve(rootDir, "input/auto-listing/auto-listing.job.mac-feishu-real.resume.generated.json");
const feishuConfigFile = path.resolve(rootDir, "input/feishu-bitable.config.json");
const childControlFile = path.resolve(rootDir, "data/auto-listing/control/auto-listing-child.json");
const controllerJobFile = path.resolve(rootDir, "data/auto-listing/control/auto-listing-controller-job.json");
const batchTransitionFile = path.resolve(rootDir, "data/auto-listing/control/auto-listing-batch-transition.json");
const externalServiceWaitFile = path.resolve(rootDir, "data/auto-listing/control/auto-listing-wait.json");
const pauseSignalFile = path.resolve(rootDir, "data/auto-listing/control/pause.requested");
const childStallExitCode = 124;
const terminalResultGracePeriodMs = 5000;
const childStallTimeoutMs = Math.max(180000, Number(process.env.AUTO_LISTING_CHILD_STALL_TIMEOUT_MS || 12 * 60 * 1000));
const maxChildRecoveryAttempts = Math.max(
  0,
  Number(process.env.AUTO_LISTING_CHILD_RECOVERY_ATTEMPTS || resolveDefaultRetryableChildFailureRecoveryAttempts())
);
let latestChildStallProgress: { activeStep?: string; activeMessage?: string } = {};

function latestPendingPublishAttemptState(): PublishAttemptState {
  const runsDir = path.resolve(rootDir, "data/auto-listing/runs");
  if (!fs.existsSync(runsDir)) {
    return "attempted_or_unknown";
  }
  const manifests = fs
    .readdirSync(runsDir)
    .map((runId) => ({
      runtimeDir: path.join(runsDir, runId),
      file: path.join(runsDir, runId, "publish-manifest.json")
    }))
    .filter((item) => fs.existsSync(item.file))
    .map((item) => ({ ...item, mtimeMs: fs.statSync(item.file).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const item of manifests) {
    const manifest = readJsonFile<{ entries?: Array<{ status?: string; runtimeKey?: string; updatedAt?: string }> }>(item.file);
    const pending = selectLatestUnresolvedPublishAttemptEntry(manifest?.entries || []);
    if (pending?.runtimeKey) {
      return readPublishAttemptState(path.join(item.runtimeDir, "publish", pending.runtimeKey));
    }
  }
  return "attempted_or_unknown";
}

function resolveDoudianLoginRecoveryShopFolder(batchFingerprint: string): string | undefined {
  const runsDir = path.resolve(rootDir, "data/auto-listing/runs");
  if (!batchFingerprint || !fs.existsSync(runsDir)) {
    return undefined;
  }
  const manifests = fs
    .readdirSync(runsDir)
    .map((runId) => ({
      file: path.join(runsDir, runId, "publish-manifest.json")
    }))
    .filter((item) => fs.existsSync(item.file))
    .map((item) => ({ ...item, mtimeMs: fs.statSync(item.file).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const item of manifests) {
    const manifest = readJsonFile<{
      entries?: Array<{
        status?: string;
        runtimeKey?: string;
        batchFingerprint?: string;
        shopFolder?: string;
        updatedAt?: string;
      }>;
    }>(item.file);
    const pending = selectLatestUnresolvedPublishAttemptEntry(
      (manifest?.entries || []).filter((entry) => entry.batchFingerprint === batchFingerprint)
    );
    if (pending?.shopFolder) {
      return path.resolve(pending.shopFolder);
    }
  }
  return undefined;
}

function hasUnresolvedPublishBoundary(batchFingerprint: string): boolean {
  const runsDir = path.resolve(rootDir, "data/auto-listing/runs");
  if (!batchFingerprint || !fs.existsSync(runsDir)) return false;
  for (const runId of fs.readdirSync(runsDir)) {
    const manifest = readJsonFile<{ entries?: Array<Record<string, unknown>> }>(
      path.join(runsDir, runId, "publish-manifest.json")
    );
    if ((manifest?.entries || []).some((entry) =>
      entry.batchFingerprint === batchFingerprint
      && entry.status === "failed"
      && !isManifestEntryAcceptedForBatchCompletion(entry as never)
    )) {
      return true;
    }
  }
  return false;
}

function readJsonFile<T>(file: string): T | undefined {
  if (!fs.existsSync(file)) {
    return undefined;
  }
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

function parseInitialMode(argv: string[]): InitialMode {
  const initialIndex = argv.indexOf("--initial");
  const value = initialIndex >= 0 ? argv[initialIndex + 1] : "full";
  if (value === "resume" || value === "full") {
    return value;
  }
  throw new Error("Usage: auto-listing-supervisor --initial <resume|full>");
}

function parseOwnedBatchFingerprint(argv: string[]): string {
  const index = argv.indexOf("--batch-fingerprint");
  return index >= 0 ? String(argv[index + 1] || "") : "";
}

function synchronizeControllerJobOwnership(batchFingerprint: string, mode: InitialMode): void {
  const resumeResultFile = mode === "resume"
    ? readJsonFile<AutoListingJobFile>(resumeJobFile)?.resultFile
    : undefined;
  const transition = resolveControllerJobBatchTransition({
    job: readJsonFile<RunnerJob>(controllerJobFile),
    supervisorPid: process.pid,
    nextBatchFingerprint: batchFingerprint,
    nextMode: mode === "resume" ? "resume-real-job" : "full-real-flow",
    nextExpectedResultFile: resumeResultFile ? path.resolve(rootDir, resumeResultFile) : undefined
  });
  if (transition.action === "refuse") {
    throw new Error("Refusing to overwrite controller ownership metadata owned by another supervisor process.");
  }
  if (transition.action === "update") {
    atomicWriteJson(controllerJobFile, transition.job);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function statIfPresent(file: string): fs.Stats | undefined {
  try {
    return fs.statSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function readMtimeMsIfPresent(file: string): number {
  return statIfPresent(file)?.mtimeMs || 0;
}

function readDirectoryEntriesIfPresent(file: string): fs.Dirent[] {
  try {
    return fs.readdirSync(file, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

function latestProgressMtimeMs(): number {
  const runsDir = path.resolve(rootDir, "data/auto-listing/runs");
  let latest = 0;
  if (fs.existsSync(runsDir)) {
    for (const runId of fs.readdirSync(runsDir)) {
      const runtimeDir = path.join(runsDir, runId);
      if (!statIfPresent(runtimeDir)?.isDirectory()) {
        continue;
      }
      for (const fileName of ["state.json", "events.ndjson", "result.json", "publish-manifest.json"]) {
        const file = path.join(runtimeDir, fileName);
        latest = Math.max(latest, readMtimeMsIfPresent(file));
      }
      const publishDir = path.join(runtimeDir, "publish");
      const pendingDirs = fs.existsSync(publishDir) ? [publishDir] : [];
      while (pendingDirs.length > 0) {
        const currentDir = pendingDirs.pop()!;
        for (const entry of readDirectoryEntriesIfPresent(currentDir)) {
          const file = path.join(currentDir, entry.name);
          if (entry.isDirectory()) {
            pendingDirs.push(file);
            continue;
          }
          const relativePath = path.relative(runtimeDir, file);
          if (isAutoListingControllerProgressArtifactRelativePath(relativePath)) {
            latest = Math.max(latest, readMtimeMsIfPresent(file));
          }
        }
      }
    }
  }
  const paidImageLedgerDir = path.resolve(rootDir, "data/auto-listing/paid-image-submissions");
  const ledgerDirs = fs.existsSync(paidImageLedgerDir) ? [paidImageLedgerDir] : [];
  while (ledgerDirs.length > 0) {
    const currentDir = ledgerDirs.pop()!;
    for (const entry of readDirectoryEntriesIfPresent(currentDir)) {
      const file = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        ledgerDirs.push(file);
        continue;
      }
      latest = Math.max(latest, readMtimeMsIfPresent(file));
    }
  }
  return latest;
}

function latestProgressSnapshot(): { activeStep?: string; activeMessage?: string } {
  const runsDir = path.resolve(rootDir, "data/auto-listing/runs");
  if (!fs.existsSync(runsDir)) {
    return {};
  }
  const eventFiles = fs
    .readdirSync(runsDir)
    .map((runId) => path.join(runsDir, runId, "events.ndjson"))
    .filter((file) => fs.existsSync(file))
    .map((file) => ({ file, mtimeMs: fs.statSync(file).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const { file } of eventFiles) {
    const lines = fs.readFileSync(file, "utf8").trim().split(/\r?\n/).filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      try {
        const event = JSON.parse(lines[index]) as { step?: string; message?: string };
        return {
          activeStep: event.step,
          activeMessage: event.message
        };
      } catch {
        continue;
      }
    }
  }
  return {};
}

function latestFailureMessage(): string {
  const runsDir = path.resolve(rootDir, "data/auto-listing/runs");
  if (!fs.existsSync(runsDir)) {
    return "";
  }
  const resultFiles = fs
    .readdirSync(runsDir)
    .map((runId) => path.join(runsDir, runId, "result.json"))
    .filter((file) => fs.existsSync(file))
    .map((file) => ({ file, mtimeMs: fs.statSync(file).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const { file } of resultFiles) {
    const result = readJsonFile<any>(file);
    if (!result || (result.ok !== false && result.status !== "failed")) {
      continue;
    }
    const failedTask = Array.isArray(result.tasks) ? result.tasks.find((task: any) => task.status === "failed" || task.error) : undefined;
    const message = String(failedTask?.error?.message || result.error?.message || result.error || "");
    const step = String(failedTask?.error?.step || failedTask?.status || result.error?.step || "");
    return step && message ? `failed at ${step}: ${message}` : message;
  }
  return "";
}

function latestTerminalResultAfter(startedAtMs: number): TerminalResultFile | undefined {
  const runsDir = path.resolve(rootDir, "data/auto-listing/runs");
  if (!fs.existsSync(runsDir)) {
    return undefined;
  }
  const resultFiles = fs
    .readdirSync(runsDir)
    .map((runId) => path.join(runsDir, runId, "result.json"))
    .filter((file) => fs.existsSync(file))
    .map((file) => ({ file, mtimeMs: fs.statSync(file).mtimeMs }))
    .filter((item) => item.mtimeMs >= startedAtMs)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const { file, mtimeMs } of resultFiles) {
    const result = readJsonFile<any>(file);
    const status = String(result?.status || "");
    if (!result || (result.ok !== true && result.ok !== false && status !== "success" && status !== "failed")) {
      continue;
    }
    return {
      file,
      ok: result.ok === true || status === "success",
      status: status || (result.ok === true ? "success" : "failed"),
      mtimeMs
    };
  }
  return undefined;
}

function terminateProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
  }
}

function forceTerminateProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      return;
    }
  }
}

function writeAutoListingControllerChildControl(pid: number, label: string): void {
  atomicWriteJson(childControlFile, { pid, label, startedAt: new Date().toISOString() });
}

function clearAutoListingControllerChildControl(pid: number): void {
  const current = readJsonFile<{ pid?: number }>(childControlFile);
  if (current?.pid === pid) {
    fs.rmSync(childControlFile, { force: true });
  }
}

function writeWaitState(status: "external_service_wait" | "doudian_login_wait", reason: string, retryDelayMs: number, attempt: number): void {
  atomicWriteJson(externalServiceWaitFile, {
    supervisorPid: process.pid,
    status,
    reason,
    attempt,
    retryAt: new Date(Date.now() + retryDelayMs).toISOString()
  });
}

function writeExternalServiceWait(reason: string, retryDelayMs: number, attempt: number): void {
  writeWaitState("external_service_wait", reason, retryDelayMs, attempt);
}

function readImageGenerationApiUrl(): string | undefined {
  const job = readJsonFile<AutoListingJobFile>(fullRealJobFile);
  const configFile = path.resolve(
    rootDir,
    job?.input?.imageGenerationConfigFile || "input/image-generation.config.json"
  );
  const config = readJsonFile<{ apiUrl?: string }>(configFile);
  return typeof config?.apiUrl === "string" && config.apiUrl.trim() ? config.apiUrl.trim() : undefined;
}

async function probeImageGenerationEndpoint(apiUrl: string): Promise<{ reachable: boolean; detail: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(apiUrl, { method: "HEAD", signal: controller.signal });
    const evaluation = evaluateImageGenerationEndpointProbe({ status: response.status, statusText: response.statusText });
    return { reachable: evaluation.passed, detail: evaluation.passed ? `HTTP ${response.status}` : evaluation.issue };
  } catch (error) {
    return {
      reachable: false,
      detail: formatImageGenerationTransportError(error)
    };
  } finally {
    clearTimeout(timer);
  }
}

async function waitForExternalServiceRecovery(
  failureMessage: string,
  maximumWaitMs: number,
  attempt: number
): Promise<void> {
  const apiUrl = readImageGenerationApiUrl();
  if (!apiUrl || !shouldProbeImageGenerationEndpointBeforeSupervisorRetry(failureMessage)) {
    writeExternalServiceWait(failureMessage, maximumWaitMs, attempt);
    await sleep(maximumWaitMs);
    return;
  }
  const deadline = Date.now() + maximumWaitMs;
  const pollMs = resolveExternalServiceProbePollMs();
  while (true) {
    const remainingMs = Math.max(0, deadline - Date.now());
    writeExternalServiceWait(failureMessage, Math.min(pollMs, remainingMs || pollMs), attempt);
    const probe = await probeImageGenerationEndpoint(apiUrl);
    if (probe.reachable) {
      console.log(`External image endpoint recovered (${probe.detail}); resuming the locked batch immediately.`);
      return;
    }
    const remainingAfterProbeMs = Math.max(0, deadline - Date.now());
    if (remainingAfterProbeMs <= 0) {
      console.log(`External image endpoint did not recover before the bounded wait elapsed. Last probe: ${probe.detail}`);
      return;
    }
    await sleep(Math.min(pollMs, remainingAfterProbeMs));
  }
}

async function waitForDoudianLoginRecovery(reason: string, ownedBatchFingerprint: string): Promise<boolean> {
  const retryDelayMs = resolveDoudianLoginRecoveryPollMs();
  const shopFolder = resolveDoudianLoginRecoveryShopFolder(ownedBatchFingerprint);
  let attempt = 0;
  while (true) {
    const currentBatchFingerprint = readBatchProgress().fingerprint;
    if (resolveAutoListingSupervisorBatchOwnership({
      ownedBatchFingerprint,
      currentBatchFingerprint
    }) === "stop_superseded_batch") {
      clearExternalServiceWait();
      console.log(
        `Auto-listing supervisor batch ${ownedBatchFingerprint || "unknown"} was superseded by ${currentBatchFingerprint || "unknown"}; stopping the old login waiter without launching work.`
      );
      return false;
    }
    if (fs.existsSync(pauseSignalFile)) {
      clearExternalServiceWait();
      return false;
    }
    attempt += 1;
    writeWaitState("doudian_login_wait", reason, retryDelayMs, attempt);
    const loginProbeHeartbeat = setInterval(() => {
      writeWaitState("doudian_login_wait", reason, retryDelayMs, attempt);
    }, Math.min(10_000, retryDelayMs));
    try {
      await assertDoudianPublishSessionReady({
        runtimeDir: path.resolve(rootDir, "data/auto-listing/control/doudian-login-recovery"),
        label: "doudian-login-recovery",
        timeoutMs: 15_000,
        shopFolder
      });
      clearExternalServiceWait();
      console.log("Doudian login recovered in the fixed headed browser; resuming the exact manifest-backed checkpoint.");
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (doudianHoldIn(message)) {
        clearExternalServiceWait();
        throw error;
      }
      writeWaitState("doudian_login_wait", isDoudianLoginRequiredFailure(message) ? reason : message, retryDelayMs, attempt);
    } finally {
      clearInterval(loginProbeHeartbeat);
    }
    await sleep(retryDelayMs);
  }
}

function clearExternalServiceWait(): void {
  fs.rmSync(externalServiceWaitFile, { force: true });
}

async function runChild(label: string, command: string, args: string[]): Promise<number | null> {
  console.log(`\n== Auto-listing child: ${label} ==`);
  const child = spawn(command, args, {
    cwd: rootDir,
    detached: true,
    env: process.env,
    stdio: "inherit"
  });
  if (child.pid) {
    writeAutoListingControllerChildControl(child.pid, label);
  }
  const childStartedAtMs = Date.now();
  let lastProgressMtime = latestProgressMtimeMs();
  let lastProgressSeenAt = Date.now();
  let killedForStall = false;
  let terminalResultExitCode: number | null | undefined;
  let acceptedTaskObservation: ReturnType<typeof resolvePaidImageChildWatchdogDecision>["acceptedTaskObservation"];
  latestChildStallProgress = {};
  const watchdog = setInterval(() => {
    const terminalResult = latestTerminalResultAfter(childStartedAtMs);
    if (
      terminalResult &&
      shouldTerminateChildAfterTerminalResult({
        terminalResultFound: true,
        terminalResultAgeMs: Date.now() - terminalResult.mtimeMs,
        gracePeriodMs: terminalResultGracePeriodMs
      })
    ) {
      terminalResultExitCode = terminalResult.ok ? 0 : 1;
      console.error(
        `Child ${label} wrote terminal result ${terminalResult.status} but remained alive after ${terminalResultGracePeriodMs}ms; terminating process group ${child.pid}. result=${terminalResult.file}`
      );
      if (child.pid) {
        terminateProcessGroup(child.pid);
        setTimeout(() => {
          if (!child.killed && child.pid) {
            forceTerminateProcessGroup(child.pid);
          }
        }, 15000).unref();
      }
      return;
    }
    const progressMtime = latestProgressMtimeMs();
    let activeProgress: { activeStep?: string; activeMessage?: string } | undefined;
    if (progressMtime > lastProgressMtime) {
      lastProgressMtime = progressMtime;
      activeProgress = latestProgressSnapshot();
      if (shouldRefreshProgressSeenAtForPaidImageWait(activeProgress)) {
        lastProgressSeenAt = Date.now();
        return;
      }
      latestChildStallProgress = activeProgress;
    }
    activeProgress = activeProgress || latestProgressSnapshot();
    const watchdogDecision = resolvePaidImageChildWatchdogDecision({
      defaultTimeoutMs: childStallTimeoutMs,
      lastProgressSeenAtMs: lastProgressSeenAt,
      nowMs: Date.now(),
      activeStep: activeProgress.activeStep,
      activeMessage: activeProgress.activeMessage,
      acceptedTaskObservation
    });
    acceptedTaskObservation = watchdogDecision.acceptedTaskObservation;
    if (!watchdogDecision.shouldTerminate) {
      return;
    }
    killedForStall = true;
    latestChildStallProgress = activeProgress;
    console.error(
      `Child ${label} made no progress for ${watchdogDecision.effectiveStallTimeoutMs}ms during ${activeProgress.activeStep || "unknown"}; terminating process group ${child.pid}. latest=${activeProgress.activeMessage || ""}`
    );
    if (child.pid) {
      terminateProcessGroup(child.pid);
      setTimeout(() => {
        if (!child.killed && child.pid) {
          forceTerminateProcessGroup(child.pid);
        }
      }, 15000).unref();
    }
  }, 5000);
  watchdog.unref();

  return await new Promise<number | null>((resolve, reject) => {
    child.once("error", (error) => {
      clearInterval(watchdog);
      if (child.pid) {
        clearAutoListingControllerChildControl(child.pid);
      }
      reject(error);
    });
    child.once("exit", (code) => {
      clearInterval(watchdog);
      if (child.pid) {
        clearAutoListingControllerChildControl(child.pid);
      }
      resolve(terminalResultExitCode !== undefined ? terminalResultExitCode : killedForStall ? childStallExitCode : code);
    });
  });
}

function loadFeishuEnv(configFile: string): NodeJS.ProcessEnv {
  if (!fs.existsSync(configFile)) {
    return process.env;
  }
  const parsed = JSON.parse(fs.readFileSync(configFile, "utf8")) as LocalFeishuConfig;
  if (!parsed.auth) {
    return process.env;
  }
  return {
    ...process.env,
    FEISHU_APP_ID: parsed.auth.appId?.trim() || "",
    FEISHU_APP_SECRET: parsed.auth.appSecret?.trim() || "",
    FEISHU_TENANT_ACCESS_TOKEN: parsed.auth.tenantAccessToken?.trim() || ""
  };
}

const feishuProductDataFile = path.resolve(rootDir, "data/feishu/products.json");
const feishuRefreshCandidateFile = path.resolve(rootDir, "data/auto-listing/control/feishu-products.refresh-candidate.json");

function runFeishuAssetsRefresh(options: { currentBatchComplete?: boolean } = {}): { status: number | null; outFile: string } {
  console.log("\n== Auto-listing child: refresh-feishu-assets ==");
  const outFile = shouldRefreshFeishuAssetsToCandidateCache({ currentBatchComplete: options.currentBatchComplete })
    ? feishuRefreshCandidateFile
    : feishuProductDataFile;
  const result = spawnSync("npm", [
    "run",
    "feishu:assets",
    "--",
    "--config",
    "./input/feishu-bitable.config.json",
    "--out",
    path.relative(rootDir, outFile),
  ], {
    cwd: rootDir,
    env: loadFeishuEnv(feishuConfigFile),
    stdio: "inherit"
  });
  if (result.error) {
    throw result.error;
  }
  return { status: result.status, outFile };
}

function readBatchProgress(): { batchComplete: boolean; fingerprint: string; recordCount: number; pendingRecordCount: number } {
  const job = readJsonFile<AutoListingJobFile>(fullRealJobFile);
  const feishuProductDataFile = path.resolve(
    rootDir,
    job?.input?.feishuProductDataFile || "data/feishu/products.json"
  );
  const processedManifestFile = path.resolve(
    rootDir,
    job?.input?.processedImageManifest || "data/auto-listing/processed-images.json"
  );
  if (!fs.existsSync(feishuProductDataFile)) {
    return { batchComplete: true, fingerprint: "", recordCount: 0, pendingRecordCount: 0 };
  }
  const records = loadFeishuProductRecords(feishuProductDataFile);
  const fingerprint = buildFeishuBatchFingerprint(records);
  const progress = summarizeFeishuBatchProgress({
    records,
    processedImages: readProcessedImages(processedManifestFile, fingerprint)
  });
  console.log(
    `Feishu batch progress: processed ${progress.processedRecordCount}/${progress.recordCount}, pending ${progress.pendingRecordCount}, batch=${fingerprint || "none"}.`
  );
  return {
    batchComplete: progress.batchComplete,
    fingerprint,
    recordCount: progress.recordCount,
    pendingRecordCount: progress.pendingRecordCount
  };
}

function currentFeishuAssetCacheUnsafe(): boolean {
  const job = readJsonFile<AutoListingJobFile>(fullRealJobFile);
  const feishuProductDataFile = path.resolve(
    rootDir,
    job?.input?.feishuProductDataFile || "data/feishu/products.json"
  );
  if (!fs.existsSync(feishuProductDataFile)) {
    return false;
  }
  const duplicate = findSharedFeishuWhiteBackgroundLocalFile(loadFeishuProductRecords(feishuProductDataFile));
  if (duplicate) {
    console.log(
      `Feishu local asset cache is unsafe; records ${duplicate.previousRecordId} and ${duplicate.recordId} share ${duplicate.filePath}. Refreshing assets before continuing.`
    );
    return true;
  }
  return false;
}

function cleanupCompletedBatchArtifacts(batchFingerprint: string): void {
  const job = readJsonFile<AutoListingJobFile>(fullRealJobFile);
  const paidImageSubmissionLedgerDir = path.resolve(
    rootDir,
    job?.input?.paidImageSubmissionLedgerDir || "data/auto-listing/paid-image-submissions"
  );
  removePaidImageBatchLedger(paidImageSubmissionLedgerDir, batchFingerprint);
  const latestResult = latestTerminalResultAfter(0);
  const activeRuntimeDir = latestResult ? path.dirname(latestResult.file) : "";
  if (!activeRuntimeDir) {
    return;
  }
  cleanupStaleRunHistory({
    runtimeRootDir: path.resolve(rootDir, "data/auto-listing/runs"),
    activeRuntimeDir,
    cleanupAfterPublish: true,
    simulateOnly: false
  });
}

function runResume(): Promise<number | null> {
  if (!prepareResumeJob()) {
    console.error("Resume launch refused because no current canonical resume plan could be derived.");
    return Promise.resolve(1);
  }
  return runChild("resume-real-job", "npm", [
    "run",
    "business:auto-listing",
    "--",
    "--job",
    resumeJobFile,
    "--allow-real"
  ]);
}

function prepareResumeJob(): boolean {
  const result = spawnSync("node", ["dist/src/cli/auto-listing-controller.js", "prepare-resume"], {
    cwd: rootDir,
    stdio: "inherit"
  });
  return result.status === 0 && fs.existsSync(resumeJobFile);
}

function runFullFlow(reason: FullFlowContinuationReason): Promise<number | null> {
  const args = ["dist/src/cli/flow-mac-feishu.js", "--real"];
  const localAssetCacheUnsafe = currentFeishuAssetCacheUnsafe();
  if (process.argv.includes("--continue-current-batch") ||
    (process.argv.includes("--feishu-cache-ready") && !localAssetCacheUnsafe) ||
    shouldSupervisorSkipFeishuAssetsRefresh(reason, localAssetCacheUnsafe)) {
    args.push("--skip-feishu-assets-refresh");
  }
  if (reason === "same_batch_pending") {
    args.push("--same-batch-pending");
  }
  if (reason === "new_batch_after_refresh") {
    args.push("--new-batch-after-refresh");
  }
  return runChild("full-real-flow", "node", args);
}

async function main(): Promise<void> {
  clearExternalServiceWait();
  const continueCurrentBatch = process.argv.includes("--continue-current-batch");
  let nextMode: InitialMode | "" = parseInitialMode(process.argv.slice(2));
  let ownedBatchFingerprint = parseOwnedBatchFingerprint(process.argv.slice(2)) || readBatchProgress().fingerprint;
  let fullFlowReason: FullFlowContinuationReason = continueCurrentBatch
    ? "same_batch_pending"
    : "initial_full";
  let childRecoveryAttempts = 0;
  let externalServiceWaitAttempts = 0;
  while (nextMode) {
    clearExternalServiceWait();
    const launchBatchFingerprint = readBatchProgress().fingerprint;
    if (resolveAutoListingSupervisorBatchOwnership({
      ownedBatchFingerprint,
      currentBatchFingerprint: launchBatchFingerprint
    }) === "stop_superseded_batch") {
      console.log(
        `Auto-listing supervisor batch ${ownedBatchFingerprint || "unknown"} was superseded by ${launchBatchFingerprint || "unknown"}; stopping before child launch.`
      );
      process.exitCode = 0;
      return;
    }
    const childMode: InitialMode = nextMode;
    synchronizeControllerJobOwnership(launchBatchFingerprint, childMode);
    const exitCode: number | null = childMode === "resume" ? await runResume() : await runFullFlow(fullFlowReason);
    fullFlowReason = "initial_full";
    const currentBatch = readBatchProgress();
    if (
      shouldContinueFullFlowAfterChildExit({
        childMode,
        exitCode,
        batchComplete: currentBatch.batchComplete
      })
    ) {
      const resumePrepared = childMode === "resume" && prepareResumeJob();
      if (resumePrepared) {
        console.log("Resume child completed a manifest-backed segment; continuing resume targets before returning to full flow.");
        nextMode = "resume";
        childRecoveryAttempts = 0;
        externalServiceWaitAttempts = 0;
        continue;
      }
      if (shouldBlockFullFlowAfterSuccessfulChild({
        childMode,
        exitCode,
        batchComplete: currentBatch.batchComplete,
        unresolvedPublishBoundary: hasUnresolvedPublishBoundary(currentBatch.fingerprint),
        resumePrepared
      })) {
        console.error("An unresolved final-submit boundary remains in the current Feishu batch; refusing to start full flow or replay earlier publish targets.");
        process.exitCode = 1;
        return;
      }
      console.log("Feishu batch still has pending products after a successful child run; continuing full real flow with the locked current Feishu cache.");
      nextMode = "full";
      fullFlowReason = "same_batch_pending";
      childRecoveryAttempts = 0;
      externalServiceWaitAttempts = 0;
      continue;
    }

    const failureProgress: { activeStep?: string; activeMessage?: string } =
      latestChildStallProgress.activeStep || latestChildStallProgress.activeMessage
        ? latestChildStallProgress
        : latestProgressSnapshot();
    const failureMessage: string =
      exitCode === childStallExitCode
        ? `child made no progress before watchdog timeout during ${failureProgress.activeStep || "unknown"}: ${failureProgress.activeMessage || ""}`.trim()
        : latestFailureMessage();
    const publishAttemptState: PublishAttemptState = latestPendingPublishAttemptState();
    const hold = doudianHoldIn(failureMessage);
    if (hold) {
      console.error(doudianHoldMessage(hold));
      process.exitCode = 1;
      return;
    }
    if (isDoudianLoginRequiredFailure(failureMessage)) {
      const resumePrepared = prepareResumeJob();
      const failedBeforePaidWork = childMode === "full" && /preflight/i.test(`${failureProgress.activeStep || ""} ${failureProgress.activeMessage || ""}`);
      if (!resumePrepared && !failedBeforePaidWork) {
        console.error("Doudian login wait requires an exact manifest-backed resume job, but resume preparation failed.");
        process.exitCode = 1;
        return;
      }
      console.log("Doudian login is unavailable; preserving the fixed headed browser and exact checkpoint while waiting for read-only session recovery.");
      if (!(await waitForDoudianLoginRecovery(failureMessage, ownedBatchFingerprint))) {
        process.exitCode = 0;
        return;
      }
      nextMode = resumePrepared ? "resume" : "full";
      fullFlowReason = "same_batch_pending";
      childRecoveryAttempts = 0;
      externalServiceWaitAttempts = 0;
      continue;
    }
    if (
      shouldRecoverFullFlowAfterChildFailure({
        childMode,
        exitCode,
        batchComplete: currentBatch.batchComplete,
        retryableFailureMessage: failureMessage,
        activeStep: failureProgress.activeStep,
        activeMessage: failureProgress.activeMessage,
        publishAttemptState,
        recoveryAttempts: childRecoveryAttempts,
        maxRecoveryAttempts: maxChildRecoveryAttempts
      })
    ) {
      const consumeRecoveryAttempt = shouldConsumeSupervisorRecoveryAttempt(failureMessage);
      if (consumeRecoveryAttempt) {
        childRecoveryAttempts += 1;
        externalServiceWaitAttempts = 0;
      } else {
        externalServiceWaitAttempts += 1;
      }
      const recoveryDelayMs = resolveSupervisorRecoveryDelayMs({
        failureMessage,
        externalServiceWaitAttempts: Math.max(0, externalServiceWaitAttempts - 1)
      });
      const recoveryMode: InitialMode =
        (childMode === "resume" && /preflight|Execution context was destroyed|Doudian publish session probe timed out/i.test(
          [failureProgress.activeStep, failureMessage].join(" ")
        )) || (publishAttemptState === "not_attempted" && /no progress|watchdog/i.test(failureMessage))
          ? "resume"
          : resolveSupervisorRecoveryChildMode(failureMessage, publishAttemptState);
      if (recoveryMode === "resume" && !prepareResumeJob()) {
        console.error("Safe resume transition was detected, but the project controller could not rebuild a resume job.");
        process.exitCode = 1;
        return;
      }
      console.log(
        isRetryableExternalServiceAvailabilityFailure(failureMessage)
          ? `External image service is temporarily unavailable; preserving the locked current Feishu batch and retrying after ${recoveryDelayMs}ms. serviceWait=${externalServiceWaitAttempts}. Reason: ${failureMessage || "unknown"}`
          : `Retryable child failure while current Feishu batch still has pending products; recovery ${childRecoveryAttempts}/${maxChildRecoveryAttempts}. Reason: ${failureMessage || "unknown"}`
      );
      if (!consumeRecoveryAttempt) {
        await waitForExternalServiceRecovery(failureMessage, recoveryDelayMs, externalServiceWaitAttempts);
      } else {
        await sleep(recoveryDelayMs);
      }
      clearExternalServiceWait();
      nextMode = recoveryMode;
      fullFlowReason = "same_batch_pending";
      continue;
    }

    if (exitCode === 0 && currentBatch.batchComplete) {
      cleanupCompletedBatchArtifacts(currentBatch.fingerprint);
      removeCompletedResumeJob(resumeJobFile, currentBatch);
      if (continueCurrentBatch) return;
      const refresh = runFeishuAssetsRefresh({ currentBatchComplete: currentBatch.batchComplete });
      if (refresh.status !== 0) {
        console.log("Feishu refresh candidate is invalid after completed batch; preserving completed batch cache.");
        process.exitCode = 0;
        return;
      }
      const refreshedCandidate = loadFeishuProductRecords(refresh.outFile);
      const refreshedCandidateFingerprint = buildFeishuBatchFingerprint(refreshedCandidate);
      const transitionEvidence: ControllerBatchTransitionEvidence = {
        supervisorPid: process.pid,
        fromBatchFingerprint: currentBatch.fingerprint,
        toBatchFingerprint: refreshedCandidateFingerprint,
        startedAt: new Date().toISOString()
      };
      atomicWriteJson(batchTransitionFile, transitionEvidence);
      let refreshedBatch: ReturnType<typeof readBatchProgress>;
      try {
        if (refreshedCandidateFingerprint !== currentBatch.fingerprint) {
          promoteFeishuListingCandidate({ rootDir, canonicalFile: feishuProductDataFile, candidateFile: refresh.outFile });
        }
        refreshedBatch = readBatchProgress();
        synchronizeControllerJobOwnership(refreshedBatch.fingerprint, "full");
      } finally {
        fs.rmSync(batchTransitionFile, { force: true });
      }
      if (shouldContinueFeishuAfterBatchRefresh({
        exitCode,
        currentBatchComplete: currentBatch.batchComplete,
        refreshedBatchChanged: currentBatch.fingerprint !== refreshedBatch.fingerprint,
        refreshedBatchComplete: refreshedBatch.batchComplete
      })) {
        console.log("Feishu table has a new batch after refresh; continuing full real flow.");
        ownedBatchFingerprint = refreshedBatch.fingerprint;
        nextMode = "full";
        fullFlowReason = "new_batch_after_refresh";
        continue;
      }
    }

    process.exitCode = exitCode ?? 1;
    return;
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
