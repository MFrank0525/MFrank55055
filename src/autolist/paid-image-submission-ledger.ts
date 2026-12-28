import crypto from "node:crypto"; import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { awaitingOriginalProviderTask, isUnsafePaidImageReplayReason, requiresSubmissionReconciliation, submitTransportFailureProvesNoPaidTaskAccepted } from "./image-generation-rules.js";
import { inspectDecodedImageFile, isFullyDecodableImageFile } from "../utils/image-integrity.js";
import { isPaidImageGatewayEvidence, persistPaidImageGatewayEvidence, type PaidImageGatewayEvidence } from "./paid-image-gateway-evidence.js";
import { isPaidImageProviderIdentityMigrationHistoryValid, isPaidImageCompletedResultValid,
  selectPaidImageProviderIdentityProofCandidate, validatePaidImageExistingResultRecoveryPlanRule,
  type PaidImageProviderIdentityMigration, type PaidImageProviderIdentityProofCandidate,
  type PaidImageProviderIdentityRotationInput } from "./paid-image-provider-identity-rules.js";
export type PaidImageSlotState =
  | "reserved"
  | "submitted"
  | "completed"
  | "failed_before_acceptance"
  | "failed_after_acceptance"
  | "ambiguous";
export type PaidImageReplayDisposition = "replayable" | "non_replayable";
export interface PaidImageSlotAuditEntry {
  state: PaidImageSlotState;
  at: string;
  owner?: PaidImageSlotOwner;
  reason?: string;
  replayDisposition?: PaidImageReplayDisposition;
}
export interface PaidImageSlotOwner {
  runId?: string;
  taskId?: string;
  pid?: number;
}
export interface PaidImageSlotRecord {
  version: 1;
  slot: number;
  requestDigest: string;
  promptDigest: string;
  state: PaidImageSlotState;
  createdAt: string;
  updatedAt: string;
  owner?: PaidImageSlotOwner;
  providerTaskId?: string;
  providerResponseSummary?: Record<string, unknown>;
  resultFile?: string;
  resultDigest?: string;
  resultProvenance?: PaidImageResultProvenance;
  reason?: string;
  replayDisposition?: PaidImageReplayDisposition;
  gatewayEvidence?: PaidImageGatewayEvidence;
  audit: PaidImageSlotAuditEntry[];
}
export interface PaidImageResultProvenance {
  kind: "operator_approved_existing_result";
  sourceSlot: number;
  sourceResultDigest: string;
  reason: string;
}
export interface PaidImageProductLedger {
  version: 1;
  batchFingerprint: string;
  recordId: string;
  expectedSlotCount: number;
  providerIdentity: string;
  sourceImageDigest: string;
  createdAt: string;
  providerIdentityMigrations?: PaidImageProviderIdentityMigration[];
  productDir: string;
}
export interface PaidImageLedgerSummary {
  expectedSlotCount: number;
  missing: number;
  reserved: number;
  submitted: number;
  completed: number;
  failedBeforeAcceptance: number;
  failedAfterAcceptance: number;
  ambiguous: number;
}
export interface PaidImageLedgerArtifactIntegrityIssue {
  code: "completed_result_missing_or_invalid";
  slot: number;
  message: string;
}
export interface PaidImageLedgerAuditInspection {
  summary: PaidImageLedgerSummary;
  errors: PaidImageLedgerArtifactIntegrityIssue[];
}
export interface PaidImageLedgerExpectedIdentity {
  batchFingerprint: string;
  recordId: string;
}
export type PaidImageSlotAction =
  | { action: "submit"; record: PaidImageSlotRecord }
  | { action: "poll"; record: PaidImageSlotRecord; providerTaskId: string }
  | { action: "reuse"; record: PaidImageSlotRecord; resultFile: string }
  | { action: "blocked_reserved" | "blocked_ambiguous"; record: PaidImageSlotRecord }
  | { action: "missing" | "retry_failed_before_acceptance" | "retry_failed_after_acceptance"; record?: PaidImageSlotRecord };
export interface InitializePaidImageProductLedgerInput {
  rootDir: string;
  batchFingerprint: string;
  recordId: string;
  expectedSlotCount: number;
  providerIdentity: string;
  sourceImageDigest: string;
}
export interface ReservePaidImageSlotInput {
  productDir: string;
  slot: number;
  requestDigest: string;
  promptDigest: string;
  owner: PaidImageSlotOwner;
  allowFailedAfterAcceptanceDigestChange?: boolean; allowFailedBeforeAcceptanceRequestDigestChange?: boolean;
}
export interface ResolvePaidImageSlotActionInput {
  productDir: string;
  slot: number;
}
export interface RecordPaidImageSubmittedInput {
  productDir: string;
  slot: number;
  providerTaskId: string;
  providerResponse?: unknown;
}
export interface ReconcileAmbiguousPaidImageTaskInput {
  productDir: string;
  slot: number;
  providerTaskId: string;
  reason: string;
  providerResponse?: unknown;
}
export interface ReconcileAmbiguousPaidImageNoAcceptanceInput {
  productDir: string;
  slot: number;
  reason: string;
}
export interface ReconcileAmbiguousPaidImageProviderFailureInput {
  productDir: string;
  slot: number;
  providerTaskId: string;
  reason: string;
}
export interface RecordPaidImageCompletedInput {
  productDir: string; slot: number; sourceFile: string;
  providerTaskId?: string; rejectedResultRecovery?: { expectedFailureReason: string; reason: string };
}
export interface RecordPaidImageRecoveredFromExistingResultInput {
  productDir: string;
  targetSlot: number;
  sourceSlot: number;
  reason: string;
}
export function validatePaidImageExistingResultRecoveryPlan(input: {
  productDir: string;
  mappings: Array<{ targetSlot: number; sourceSlot: number }>;
}): void {
  const product = readProductLedger(input.productDir);
  validatePaidImageExistingResultRecoveryPlanRule({
    expectedSlotCount: product.expectedSlotCount,
    mappings: input.mappings,
    readRecord: (slot) => readSlotRecord(input.productDir, slot),
    sha256File
  });
}
export interface RecordPaidImageAmbiguousInput {
  productDir: string;
  slot: number;
  reason: string;
  providerResponse?: unknown;
  replayDisposition?: PaidImageReplayDisposition;
  responseEvidenceFile?: string;
  responseStatus?: number;
}
export interface RecordPaidImageFailedBeforeAcceptanceInput {
  productDir: string;
  slot: number;
  reason: string;
  replayDisposition?: PaidImageReplayDisposition;
}
export interface ApprovePaidImageRechargeRetryInput {
  productDir: string;
  slot: number;
  reason: string;
}
export interface RecordPaidImageFailedAfterAcceptanceInput {
  productDir: string;
  slot: number;
  providerTaskId?: string;
  reason: string;
  providerResponse?: unknown;
  replayDisposition?: PaidImageReplayDisposition;
}
const states = new Set<PaidImageSlotState>([
  "reserved",
  "submitted",
  "completed",
  "failed_before_acceptance",
  "failed_after_acceptance",
  "ambiguous"
]);
export function sha256Text(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}
export function sha256File(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
function requireNonEmpty(value: string, name: string): string {
  if (!value || !value.trim()) {
    throw new Error(`${name} must be non-empty`);
  }
  return value;
}
function sanitizePathSegment(value: string, name: string): string {
  const original = requireNonEmpty(value, name);
  const readable = original
    .normalize("NFKC")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^\.+|\.+$/g, "")
    .replace(/-+/g, "-")
    .slice(0, 80) || "identity";
  return `${readable}-${sha256Text(original).slice(0, 12)}`;
}
export function paidImageProductLedgerDir(rootDir: string, batchFingerprint: string, recordId: string): string {
  requireNonEmpty(rootDir, "rootDir");
  return path.join(
    paidImageBatchLedgerDir(rootDir, batchFingerprint),
    sanitizePathSegment(recordId, "recordId")
  );
}
export function paidImageBatchLedgerDir(rootDir: string, batchFingerprint: string): string {
  requireNonEmpty(rootDir, "rootDir");
  return path.join(path.resolve(rootDir), sanitizePathSegment(batchFingerprint, "batchFingerprint"));
}
export function removePaidImageProductLedger(rootDir: string, batchFingerprint: string, recordId: string): boolean {
  const productDir = paidImageProductLedgerDir(rootDir, batchFingerprint, recordId);
  if (!fs.existsSync(productDir)) {
    return false;
  }
  fs.rmSync(productDir, { recursive: true, force: true });
  const batchDir = paidImageBatchLedgerDir(rootDir, batchFingerprint);
  if (fs.existsSync(batchDir) && fs.readdirSync(batchDir).length === 0) {
    fs.rmSync(batchDir, { recursive: true, force: true });
  }
  return true;
}
export function removePaidImageBatchLedger(rootDir: string, batchFingerprint: string): boolean {
  const batchDir = paidImageBatchLedgerDir(rootDir, batchFingerprint);
  if (!fs.existsSync(batchDir)) {
    return false;
  }
  fs.rmSync(batchDir, { recursive: true, force: true });
  return true;
}
function productFile(productDir: string): string {
  return path.join(productDir, "product.json");
}
function slotFile(productDir: string, slot: number): string {
  return path.join(productDir, "slots", `${String(slot).padStart(2, "0")}.json`);
}
function wait(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}
interface LedgerLockMetadata {
  pid: number;
  acquiredAt: string;
  token: string;
  processIdentity?: string;
  processIdentitySource?: ProcessIdentitySource;
}
type ProcessIdentitySource = "ps-lstart-command-sha256" | "local-process-start-sha256" | "local-fallback";
interface ProcessIdentity {
  identity: string;
  source: ProcessIdentitySource;
}
const staleLockTimeoutMs = 60_000;
const currentProcessFallbackIdentity = sha256Text(
  `${process.pid}|${Math.round(Date.now() - process.uptime() * 1000)}|${process.execPath}`
);
function queryProcessIdentity(pid: number): ProcessIdentity | undefined {
  if (pid === process.pid) {
    return currentPaidImageLedgerProcessIdentity();
  }
  try {
    const output = execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart=,command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1_000
    }).trim();
    return output ? { identity: sha256Text(output), source: "ps-lstart-command-sha256" } : undefined;
  } catch {
    return undefined;
  }
}

export function currentPaidImageLedgerProcessIdentity(): ProcessIdentity {
  try {
    const output = execFileSync("/bin/ps", ["-p", String(process.pid), "-o", "lstart=,command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1_000
    }).trim();
    return output
      ? { identity: sha256Text(output), source: "ps-lstart-command-sha256" }
      : { identity: currentProcessFallbackIdentity, source: "local-process-start-sha256" };
  } catch {
    return { identity: currentProcessFallbackIdentity, source: "local-process-start-sha256" };
  }
}

function readLockMetadata(lockFile: string): LedgerLockMetadata | undefined {
  try {
    const value = JSON.parse(fs.readFileSync(lockFile, "utf8")) as Partial<LedgerLockMetadata>;
    if (
      Number.isInteger(value.pid) &&
      typeof value.acquiredAt === "string" &&
      Number.isFinite(Date.parse(value.acquiredAt)) &&
      typeof value.token === "string" &&
      /^[a-f0-9-]{16,}$/.test(value.token) &&
      (value.processIdentity === undefined ||
        (typeof value.processIdentity === "string" && value.processIdentity.length > 0 && value.processIdentity.length <= 128)) &&
      (value.processIdentitySource === undefined ||
        value.processIdentitySource === "ps-lstart-command-sha256" ||
        value.processIdentitySource === "local-process-start-sha256" ||
        value.processIdentitySource === "local-fallback")
    ) {
      return value as LedgerLockMetadata;
    }
  } catch {
    // A lock without complete valid metadata cannot be proven stale.
  }
  return undefined;
}

function processLiveness(pid: number): "alive" | "dead" | "unknown" {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      return "dead";
    }
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      return "alive";
    }
    return "unknown";
  }
}

function isProvablyStaleLock(metadata: LedgerLockMetadata): boolean {
  const ageMs = Date.now() - Date.parse(metadata.acquiredAt);
  const liveness = processLiveness(metadata.pid);
  if (liveness === "dead") {
    return true;
  }
  const currentIdentity = queryProcessIdentity(metadata.pid);
  if (
    metadata.processIdentity &&
    metadata.processIdentitySource !== "local-fallback" &&
    currentIdentity &&
    currentIdentity.source === metadata.processIdentitySource
  ) {
    return metadata.processIdentity !== currentIdentity.identity;
  }
  if (liveness === "alive") {
    return false;
  }
  return ageMs >= staleLockTimeoutMs;
}

function tryCreateMetadataLock(lockFile: string): LedgerLockMetadata | undefined {
  const processIdentity = currentPaidImageLedgerProcessIdentity();
  const metadata: LedgerLockMetadata = {
    pid: process.pid,
    acquiredAt: new Date().toISOString(),
    token: crypto.randomUUID(),
    processIdentity: processIdentity.identity,
    processIdentitySource: processIdentity.source
  };
  const candidate = `${lockFile}.${metadata.token}.candidate.lock`;
  let fd: number | undefined;
  try {
    fd = fs.openSync(candidate, "wx");
    fs.writeFileSync(fd, JSON.stringify(metadata) + "\n", "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    try {
      fs.linkSync(candidate, lockFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        return undefined;
      }
      throw error;
    }
    fsyncDirectory(path.dirname(lockFile));
    return metadata;
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
    if (fs.existsSync(candidate)) {
      fs.unlinkSync(candidate);
    }
  }
}

function removeProvablyStaleLock(lockFile: string): boolean {
  const metadata = readLockMetadata(lockFile);
  if (metadata && isProvablyStaleLock(metadata) && readLockMetadata(lockFile)?.token === metadata.token) {
    fs.unlinkSync(lockFile);
    fsyncDirectory(path.dirname(lockFile));
    return true;
  }
  return false;
}

function recoverProvablyStaleLock(lockFile: string): boolean {
  const recoveryLock = `${lockFile}.recovery.lock`;
  const recoveryMetadata = tryCreateMetadataLock(recoveryLock);
  if (!recoveryMetadata) {
    removeProvablyStaleLock(recoveryLock);
    return false;
  }
  try {
    return removeProvablyStaleLock(lockFile);
  } finally {
    releaseExclusiveLock(recoveryLock, recoveryMetadata);
  }
}

function acquireExclusiveLock(lockFile: string): LedgerLockMetadata {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (fs.existsSync(`${lockFile}.recovery.lock`)) {
      removeProvablyStaleLock(`${lockFile}.recovery.lock`);
      wait(10);
      continue;
    }
    const metadata = tryCreateMetadataLock(lockFile);
    if (metadata) {
      return metadata;
    }
    recoverProvablyStaleLock(lockFile);
    wait(10);
  }
  throw new Error(`timed out waiting for paid image ledger lock: ${lockFile}`);
}

function releaseExclusiveLock(lockFile: string, metadata: LedgerLockMetadata): void {
  if (readLockMetadata(lockFile)?.token !== metadata.token) {
    throw new Error(`paid image ledger lock ownership changed before release: ${lockFile}`);
  }
  fs.unlinkSync(lockFile);
  fsyncDirectory(path.dirname(lockFile));
}

function withSlotLock<T>(productDir: string, slot: number, action: () => T): T {
  const lockFile = `${slotFile(productDir, slot)}.lock`;
  const metadata = acquireExclusiveLock(lockFile);
  try {
    return action();
  } finally {
    releaseExclusiveLock(lockFile, metadata);
  }
}

function waitForSlotLock(productDir: string, slot: number): void {
  const lockFile = `${slotFile(productDir, slot)}.lock`;
  for (let attempt = 0; attempt < 500 && fs.existsSync(lockFile); attempt += 1) {
    recoverProvablyStaleLock(lockFile);
    wait(10);
  }
  if (fs.existsSync(lockFile)) {
    throw new Error(`timed out waiting for paid image ledger lock: ${lockFile}`);
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`invalid ledger JSON at ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function readSlotJson(file: string): unknown {
  let lastError: unknown;
  for (let attempt = 0; attempt < 500; attempt += 1) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      lastError = error;
      wait(10);
    }
  }
  throw new Error(`invalid ledger JSON at ${file}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function atomicWriteJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(temp, "wx");
    fs.writeFileSync(fd, JSON.stringify(value, null, 2) + "\n", "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, file);
    fsyncDirectory(path.dirname(file));
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
    if (fs.existsSync(temp)) {
      fs.unlinkSync(temp);
    }
  }
}

function fsyncDirectory(directory: string): void {
  const fd = fs.openSync(directory, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function validateProductLedger(value: unknown, expected?: InitializePaidImageProductLedgerInput): PaidImageProductLedger {
  if (!value || typeof value !== "object") {
    throw new Error("invalid paid image product ledger");
  }
  const ledger = value as PaidImageProductLedger;
  if (
    ledger.version !== 1 ||
    typeof ledger.batchFingerprint !== "string" ||
    typeof ledger.recordId !== "string" ||
    !Number.isInteger(ledger.expectedSlotCount) ||
    ledger.expectedSlotCount < 1 ||
    ledger.expectedSlotCount > 20 ||
    typeof ledger.providerIdentity !== "string" ||
    typeof ledger.sourceImageDigest !== "string" ||
    typeof ledger.createdAt !== "string" ||
    !isPaidImageProviderIdentityMigrationHistoryValid(ledger.providerIdentityMigrations)
  ) {
    throw new Error("invalid paid image product ledger");
  }
  if (
    expected &&
    (ledger.batchFingerprint !== expected.batchFingerprint ||
      ledger.recordId !== expected.recordId ||
      ledger.expectedSlotCount !== expected.expectedSlotCount ||
      ledger.providerIdentity !== expected.providerIdentity ||
      ledger.sourceImageDigest !== expected.sourceImageDigest)
  ) {
    throw new Error("paid image product ledger identity conflict");
  }
  return ledger;
}

function readProductLedger(productDir: string, expectedIdentity?: PaidImageLedgerExpectedIdentity): PaidImageProductLedger {
  const ledger = validateProductLedger(readJson(productFile(productDir)));
  if (
    expectedIdentity &&
    (ledger.batchFingerprint !== expectedIdentity.batchFingerprint || ledger.recordId !== expectedIdentity.recordId)
  ) {
    throw new Error("paid image product ledger identity conflict");
  }
  return { ...ledger, productDir };
}

export function resolvePaidImageProviderIdentityProofCandidate(productDir: string): PaidImageProviderIdentityProofCandidate | undefined {
  const product = readProductLedger(productDir);
  const records = Array.from({ length: product.expectedSlotCount }, (_, index) => readSlotRecord(productDir, index + 1))
    .filter((record): record is PaidImageSlotRecord => Boolean(record));
  return selectPaidImageProviderIdentityProofCandidate({
    currentProviderIdentity: product.providerIdentity,
    records,
    resultIsValid: (record) => isPaidImageCompletedResultValid(record as PaidImageSlotRecord, sha256File)
  });
}

export function rotatePaidImageProviderIdentityWithAuthenticatedTaskProof(
  input: PaidImageProviderIdentityRotationInput
): PaidImageProductLedger {
  requireNonEmpty(input.nextProviderIdentity, "nextProviderIdentity");
  const file = productFile(input.productDir);
  const lockFile = `${file}.lock`;
  const lockMetadata = acquireExclusiveLock(lockFile);
  try {
    const product = validateProductLedger(readJson(file));
    if (product.providerIdentity === input.nextProviderIdentity) return { ...product, productDir: input.productDir };
    if (product.providerIdentity !== input.previousProviderIdentity) {
      throw new Error("paid image provider identity changed while proof was being verified");
    }
    const proofRecord = Array.from({ length: product.expectedSlotCount }, (_, index) =>
      readSlotRecordUnlocked(input.productDir, index + 1)
    ).find((record) => record?.state === "completed" && record.providerTaskId === input.proofProviderTaskId &&
      record.resultDigest === input.proofResultDigest && record.resultFile && fs.existsSync(record.resultFile) &&
      sha256File(record.resultFile) === input.proofResultDigest && isFullyDecodableImageFile(record.resultFile));
    if (!proofRecord) throw new Error("paid image provider identity proof does not match a valid completed slot");
    const next: PaidImageProductLedger = {
      ...product,
      providerIdentity: input.nextProviderIdentity,
      providerIdentityMigrations: [...(product.providerIdentityMigrations || []), {
        at: new Date().toISOString(), previousProviderIdentity: product.providerIdentity,
        nextProviderIdentity: input.nextProviderIdentity, proofProviderTaskId: input.proofProviderTaskId,
        proofResultDigest: input.proofResultDigest
      }],
      productDir: input.productDir
    };
    atomicWriteJson(file, next);
    return validateProductLedger(next);
  } finally {
    releaseExclusiveLock(lockFile, lockMetadata);
  }
}

export function readPaidImageProductLedger(productDir: string, expectedIdentity?: PaidImageLedgerExpectedIdentity): PaidImageProductLedger {
  return readProductLedger(productDir, expectedIdentity);
}

function productLedgerHasAcceptedOrActivePaidSlots(productDir: string, expectedSlotCount: number): boolean {
  for (let slot = 1; slot <= expectedSlotCount; slot += 1) {
    const file = slotFile(productDir, slot);
    if (!fs.existsSync(file)) {
      continue;
    }
    const record = validateSlotRecord(readSlotJson(file), slot);
    if (record.state !== "failed_before_acceptance") {
      return true;
    }
  }
  return false;
}

function validateSlotRange(productDir: string, slot: number): PaidImageProductLedger {
  const ledger = readProductLedger(productDir);
  if (!Number.isInteger(slot) || slot < 1 || slot > ledger.expectedSlotCount) {
    throw new Error(`paid image slot ${slot} is outside expected range 1-${ledger.expectedSlotCount}`);
  }
  return ledger;
}

function isValidLegacyPersistedText(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 500 || /[\u0000-\u001f\u007f]/.test(value)) {
    return false;
  }
  const urlExempted = value.replace(/https?:\/\/[^\s"',}]+/gi, "[legacy url]");
  return sanitizeCurrentPersistedText(urlExempted) === urlExempted;
}

function isValidOwner(value: unknown): value is PaidImageSlotOwner {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const owner = value as PaidImageSlotOwner;
  return (
    Object.keys(value).every((key) => key === "runId" || key === "taskId" || key === "pid") &&
    (owner.runId === undefined || isValidLegacyPersistedText(owner.runId)) &&
    (owner.taskId === undefined || isValidLegacyPersistedText(owner.taskId)) &&
    (owner.pid === undefined || Number.isInteger(owner.pid))
  );
}

function validateAudit(value: unknown): value is PaidImageSlotAuditEntry[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        states.has((entry as PaidImageSlotAuditEntry).state) &&
        typeof (entry as PaidImageSlotAuditEntry).at === "string" &&
        ((entry as PaidImageSlotAuditEntry).reason === undefined ||
          isValidLegacyPersistedText((entry as PaidImageSlotAuditEntry).reason)) &&
        ((entry as PaidImageSlotAuditEntry).replayDisposition === undefined ||
          (entry as PaidImageSlotAuditEntry).replayDisposition === "replayable" ||
          (entry as PaidImageSlotAuditEntry).replayDisposition === "non_replayable") &&
        ((entry as PaidImageSlotAuditEntry).owner === undefined || isValidOwner((entry as PaidImageSlotAuditEntry).owner))
    )
  );
}

function isSafeProviderTaskId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value);
}

function isPlainScalarRecord(value: unknown): value is Record<string, string | number | boolean | null> {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value as Record<string, unknown>).every(
      (item) =>
        isValidLegacyPersistedText(item) ||
        typeof item === "number" ||
        typeof item === "boolean" ||
        item === null
    )
  );
}

function validateSlotRecord(value: unknown, expectedSlot: number): PaidImageSlotRecord {
  if (!value || typeof value !== "object") {
    throw new Error(`invalid paid image slot record for slot ${expectedSlot}`);
  }
  const record = value as PaidImageSlotRecord;
  if (
    record.version !== 1 ||
    record.slot !== expectedSlot ||
    typeof record.requestDigest !== "string" ||
    !record.requestDigest ||
    typeof record.promptDigest !== "string" ||
    !record.promptDigest ||
    !states.has(record.state) ||
    typeof record.createdAt !== "string" ||
    typeof record.updatedAt !== "string" ||
    !validateAudit(record.audit) ||
    record.audit.at(-1)?.state !== record.state ||
    (record.providerTaskId !== undefined && !isSafeProviderTaskId(record.providerTaskId)) ||
    (record.providerResponseSummary !== undefined && !isPlainScalarRecord(record.providerResponseSummary)) ||
    (record.gatewayEvidence !== undefined && !isPaidImageGatewayEvidence(record.gatewayEvidence)) ||
    (record.resultFile !== undefined && (typeof record.resultFile !== "string" || !path.isAbsolute(record.resultFile))) ||
    (record.resultDigest !== undefined &&
      (typeof record.resultDigest !== "string" || !/^[a-f0-9]{64}$/.test(record.resultDigest))) ||
    (record.resultProvenance !== undefined &&
      (record.resultProvenance.kind !== "operator_approved_existing_result" ||
        !Number.isInteger(record.resultProvenance.sourceSlot) ||
        record.resultProvenance.sourceSlot < 1 ||
        !/^[a-f0-9]{64}$/.test(record.resultProvenance.sourceResultDigest) ||
        !isValidLegacyPersistedText(record.resultProvenance.reason))) ||
    (record.reason !== undefined && !isValidLegacyPersistedText(record.reason)) ||
    (record.replayDisposition !== undefined &&
      record.replayDisposition !== "replayable" &&
      record.replayDisposition !== "non_replayable") ||
    (record.owner !== undefined && !isValidOwner(record.owner))
  ) {
    throw new Error(`invalid paid image slot record for slot ${expectedSlot}`);
  }
  if (record.state === "submitted" && !record.providerTaskId) {
    throw new Error(`invalid paid image slot record for slot ${expectedSlot}: submitted task id missing`);
  }
  if (record.state === "completed" && (!record.resultFile || !record.resultDigest)) {
    throw new Error(`invalid paid image slot record for slot ${expectedSlot}: completed result missing`);
  }
  return record;
}

function readSlotRecordUnlocked(productDir: string, slot: number): PaidImageSlotRecord | undefined {
  validateSlotRange(productDir, slot);
  const file = slotFile(productDir, slot);
  return fs.existsSync(file) ? validateSlotRecord(readSlotJson(file), slot) : undefined;
}

function readSlotRecord(productDir: string, slot: number): PaidImageSlotRecord | undefined {
  validateSlotRange(productDir, slot);
  waitForSlotLock(productDir, slot);
  return readSlotRecordUnlocked(productDir, slot);
}

function assertSlotIdentity(record: PaidImageSlotRecord, requestDigest: string, promptDigest: string): void {
  if (record.requestDigest !== requestDigest || record.promptDigest !== promptDigest) {
    throw new Error(`paid image slot identity conflict for slot ${record.slot}`);
  }
}

function sanitizeCurrentPersistedText(value: string): string {
  const redacted = value
    .replace(
      /(authorization|bearer|api(?:[-_\s]?key)|secret|token|cookie|sig|signature)(["'\s:=]+)([^&"'\s,}]+)/gi,
      "$1$2[redacted]"
    )
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "[redacted api key]")
    .replace(/https?:\/\/[^\s"',}]+/gi, "[redacted url]");
  if (
    redacted.length > 500 ||
    /[\u0000-\u001f\u007f]/.test(redacted) ||
    /data:[^;,]+;base64,|bearer\s|authorization|api(?:[_-\s]?key)|access[_-]?token|secret/i.test(redacted) ||
    (redacted.length >= 128 && /^[A-Za-z0-9+/_=-]+$/.test(redacted))
  ) {
    return "[redacted]";
  }
  return redacted;
}

function cleanText(value: string): string {
  return sanitizeCurrentPersistedText(value);
}

function providerResponseSummary(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const allowed = new Set(["id", "task_id", "taskId", "status", "state", "code", "message", "error"]);
  const summary: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!allowed.has(key)) {
      continue;
    }
    if (typeof item === "string") {
      summary[key] = cleanText(item);
    } else if (typeof item === "number" || typeof item === "boolean" || item === null) {
      summary[key] = item;
    }
  }
  return Object.keys(summary).length ? summary : undefined;
}

export function initializePaidImageProductLedger(input: InitializePaidImageProductLedgerInput): PaidImageProductLedger {
  requireNonEmpty(input.providerIdentity, "providerIdentity");
  requireNonEmpty(input.sourceImageDigest, "sourceImageDigest");
  if (!Number.isInteger(input.expectedSlotCount) || input.expectedSlotCount < 1 || input.expectedSlotCount > 20) {
    throw new Error("expectedSlotCount must be an integer between 1 and 20");
  }
  const productDir = paidImageProductLedgerDir(input.rootDir, input.batchFingerprint, input.recordId);
  fs.mkdirSync(path.join(productDir, "slots"), { recursive: true });
  fs.mkdirSync(path.join(productDir, "results"), { recursive: true });
  const created: PaidImageProductLedger = {
    version: 1,
    batchFingerprint: input.batchFingerprint,
    recordId: input.recordId,
    expectedSlotCount: input.expectedSlotCount,
    providerIdentity: input.providerIdentity,
    sourceImageDigest: input.sourceImageDigest,
    createdAt: new Date().toISOString(),
    productDir
  };
  const file = productFile(productDir);
  const lockFile = `${file}.lock`;
  const lockMetadata = acquireExclusiveLock(lockFile);
  try {
    if (!fs.existsSync(file)) {
      atomicWriteJson(file, created);
    }
    let existing = validateProductLedger(readJson(file));
    const onlyProviderChanged =
      existing.batchFingerprint === input.batchFingerprint &&
      existing.recordId === input.recordId &&
      existing.expectedSlotCount === input.expectedSlotCount &&
      existing.sourceImageDigest === input.sourceImageDigest &&
      existing.providerIdentity !== input.providerIdentity;
    if (onlyProviderChanged && !productLedgerHasAcceptedOrActivePaidSlots(productDir, existing.expectedSlotCount)) {
      existing = { ...existing, providerIdentity: input.providerIdentity };
      atomicWriteJson(file, existing);
    }
    existing = validateProductLedger(readJson(file), input);
    return { ...existing, productDir };
  } finally {
    releaseExclusiveLock(lockFile, lockMetadata);
  }
}

function preserveUnsettledPaidSubmission(productDir: string, record: PaidImageSlotRecord): PaidImageSlotRecord {
  if (requiresSubmissionReconciliation(record)) {
    return transitionSlotUnlocked(productDir, record.slot, [record.state], "ambiguous", {
      reason: "submit_outcome_unknown: previous transport error requires provider reconciliation",
      replayDisposition: undefined
    });
  }
  if (awaitingOriginalProviderTask(record)) {
    return transitionSlotUnlocked(productDir, record.slot, [record.state], "submitted", {
      reason: "Provider did not confirm failure after queue observation. Poll the original task."
    });
  }
  return record;
}

export function reconcileLegacyUnsettledPaidSubmissions(productDir: string): void {
  const product = readProductLedger(productDir);
  for (let slot = 1; slot <= product.expectedSlotCount; slot += 1) {
    withSlotLock(productDir, slot, () => {
      const record = readSlotRecordUnlocked(productDir, slot);
      if (record) preserveUnsettledPaidSubmission(productDir, record);
    });
  }
}

function actionForRecord(record: PaidImageSlotRecord): PaidImageSlotAction {
  switch (record.state) {
    case "reserved":
      return { action: "blocked_reserved", record };
    case "submitted":
      return { action: "poll", record, providerTaskId: record.providerTaskId! };
    case "completed":
      if (
        !fs.existsSync(record.resultFile!) ||
        sha256File(record.resultFile!) !== record.resultDigest ||
        !isFullyDecodableImageFile(record.resultFile!)
      ) {
        if (record.providerTaskId) {
          return { action: "poll", record, providerTaskId: record.providerTaskId };
        }
        throw new Error(`completed paid image result is missing or invalid for slot ${record.slot}`);
      }
      return { action: "reuse", record, resultFile: record.resultFile! };
    case "ambiguous":
      if (isAutoRetryableNoAcceptanceAmbiguousRecord(record)) {
        return { action: "retry_failed_before_acceptance", record };
      }
      return { action: "blocked_ambiguous", record };
    case "failed_before_acceptance":
      return requiresSubmissionReconciliation(record)
        ? { action: "blocked_ambiguous", record }
        : { action: "retry_failed_before_acceptance", record };
    case "failed_after_acceptance":
      return awaitingOriginalProviderTask(record)
        ? { action: "poll", record, providerTaskId: record.providerTaskId! }
        : { action: "retry_failed_after_acceptance", record };
  }
}

function isAutoRetryableNoAcceptanceAmbiguousRecord(record: PaidImageSlotRecord): boolean {
  return (
    record.state === "ambiguous" &&
    !record.providerTaskId &&
    !record.providerResponseSummary &&
    submitTransportFailureProvesNoPaidTaskAccepted(record.reason || "")
  );
}

function createReservedRecord(input: ReservePaidImageSlotInput, audit: PaidImageSlotAuditEntry[] = []): PaidImageSlotRecord {
  const at = new Date().toISOString();
  const cleanOwner = {
    ...(input.owner.runId ? { runId: cleanText(input.owner.runId) } : {}),
    ...(input.owner.taskId ? { taskId: cleanText(input.owner.taskId) } : {}),
    ...(Number.isInteger(input.owner.pid) ? { pid: input.owner.pid } : {})
  };
  return {
    version: 1,
    slot: input.slot,
    requestDigest: requireNonEmpty(input.requestDigest, "requestDigest"),
    promptDigest: requireNonEmpty(input.promptDigest, "promptDigest"),
    state: "reserved",
    createdAt: audit[0]?.at || at,
    updatedAt: at,
    owner: cleanOwner,
    audit: [...audit, { state: "reserved", at, owner: cleanOwner }]
  };
}

export function reservePaidImageSlot(input: ReservePaidImageSlotInput): PaidImageSlotAction {
  validateSlotRange(input.productDir, input.slot);
  const file = slotFile(input.productDir, input.slot);
  const reserved = createReservedRecord(input);
  let reservationFd: number | undefined;
  try {
    reservationFd = fs.openSync(file, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
  if (reservationFd !== undefined) {
    try {
      fs.writeFileSync(reservationFd, JSON.stringify(reserved, null, 2) + "\n", "utf8");
      fs.fsyncSync(reservationFd);
    } finally {
      fs.closeSync(reservationFd);
    }
    fsyncDirectory(path.dirname(file));
    return { action: "submit", record: reserved };
  }

  return withSlotLock(input.productDir, input.slot, () => {
    const original = readSlotRecordUnlocked(input.productDir, input.slot);
    if (!original) {
      throw new Error(`paid image slot ${input.slot} disappeared after reservation conflict`);
    }
    const existing = preserveUnsettledPaidSubmission(input.productDir, original);
    const allowFailedAfterAcceptanceDigestChange =
      input.allowFailedAfterAcceptanceDigestChange === true && existing.state === "failed_after_acceptance";
    const allowFailedBeforeAcceptanceRequestDigestChange = input.allowFailedBeforeAcceptanceRequestDigestChange === true && existing.state === "failed_before_acceptance" && existing.promptDigest === input.promptDigest;
    if (!allowFailedAfterAcceptanceDigestChange && !allowFailedBeforeAcceptanceRequestDigestChange) {
      assertSlotIdentity(existing, input.requestDigest, input.promptDigest);
    }
    if (isAutoRetryableNoAcceptanceAmbiguousRecord(existing)) {
      const failedBeforeAcceptance = transitionSlotUnlocked(input.productDir, input.slot, ["ambiguous"], "failed_before_acceptance", {
        reason: `auto no-acceptance reconciliation: ${existing.reason || "submit transport failed before provider task id"}`
      });
      const reacquired = createReservedRecord(input, failedBeforeAcceptance.audit);
      atomicWriteJson(slotFile(input.productDir, input.slot), reacquired);
      return { action: "submit", record: reacquired };
    }
    if (existing.state !== "failed_before_acceptance" && existing.state !== "failed_after_acceptance") {
      return actionForRecord(existing);
    }
    const reacquired = createReservedRecord(input, existing.audit);
    atomicWriteJson(slotFile(input.productDir, input.slot), reacquired);
    return { action: "submit", record: reacquired };
  });
}

export function resolvePaidImageSlotAction(input: ResolvePaidImageSlotActionInput): PaidImageSlotAction {
  const record = readSlotRecord(input.productDir, input.slot);
  return record ? actionForRecord(record) : { action: "missing" };
}

export function readPaidImageSlotRecord(input: ResolvePaidImageSlotActionInput): PaidImageSlotRecord | undefined {
  return readSlotRecord(input.productDir, input.slot);
}

function transitionSlot(
  productDir: string,
  slot: number,
  allowedStates: PaidImageSlotState[],
  nextState: PaidImageSlotState,
  changes: Partial<PaidImageSlotRecord>
): PaidImageSlotRecord {
  validateSlotRange(productDir, slot);
  return withSlotLock(productDir, slot, () => transitionSlotUnlocked(productDir, slot, allowedStates, nextState, changes));
}

function transitionSlotUnlocked(
  productDir: string,
  slot: number,
  allowedStates: PaidImageSlotState[],
  nextState: PaidImageSlotState,
  changes: Partial<PaidImageSlotRecord>
): PaidImageSlotRecord {
  const record = readSlotRecordUnlocked(productDir, slot);
  if (!record || !allowedStates.includes(record.state)) {
    throw new Error(`invalid slot transition for slot ${slot}: ${record?.state || "missing"} -> ${nextState}`);
  }
  const at = new Date().toISOString();
  const next: PaidImageSlotRecord = {
    ...record,
    ...changes,
    state: nextState,
    updatedAt: at,
    audit: [
      ...record.audit,
      {
        state: nextState,
        at,
        ...(changes.reason ? { reason: cleanText(changes.reason) } : {}),
        ...(changes.replayDisposition ? { replayDisposition: changes.replayDisposition } : {})
      }
    ]
  };
  atomicWriteJson(slotFile(productDir, slot), next);
  return validateSlotRecord(next, slot);
}

export function recordPaidImageSubmitted(input: RecordPaidImageSubmittedInput): PaidImageSlotRecord {
  if (!isSafeProviderTaskId(input.providerTaskId)) {
    throw new Error("providerTaskId must be a bounded safe scalar");
  }
  return transitionSlot(input.productDir, input.slot, ["reserved"], "submitted", {
    providerTaskId: input.providerTaskId,
    providerResponseSummary: providerResponseSummary(input.providerResponse)
  });
}

export function reconcileAmbiguousPaidImageTask(input: ReconcileAmbiguousPaidImageTaskInput): PaidImageSlotRecord {
  if (!isSafeProviderTaskId(input.providerTaskId)) {
    throw new Error("providerTaskId must be a bounded safe scalar");
  }
  validateSlotRange(input.productDir, input.slot);
  return withSlotLock(input.productDir, input.slot, () => {
    const record = readSlotRecordUnlocked(input.productDir, input.slot);
    if (!record || record.state !== "ambiguous") {
      throw new Error(`invalid slot reconciliation for slot ${input.slot}: ${record?.state || "missing"} -> submitted`);
    }
    if (record.providerTaskId && record.providerTaskId !== input.providerTaskId) {
      throw new Error(`provider task id mismatch for ambiguous slot ${input.slot}`);
    }
    for (const file of fs.readdirSync(path.join(input.productDir, "slots"))) {
      const match = /^(\d+)\.json$/.exec(file);
      if (!match || Number(match[1]) === input.slot) {
        continue;
      }
      const other = readSlotRecordUnlocked(input.productDir, Number(match[1]));
      if (other?.providerTaskId === input.providerTaskId) {
        throw new Error(`provider task ${input.providerTaskId} already belongs to slot ${other.slot}`);
      }
    }
    return transitionSlotUnlocked(input.productDir, input.slot, ["ambiguous"], "submitted", {
      providerTaskId: input.providerTaskId,
      reason: cleanText(requireNonEmpty(input.reason, "reason")),
      providerResponseSummary: providerResponseSummary(input.providerResponse)
    });
  });
}

export function reconcileAmbiguousPaidImageNoAcceptance(
  input: ReconcileAmbiguousPaidImageNoAcceptanceInput
): PaidImageSlotRecord {
  validateSlotRange(input.productDir, input.slot);
  return withSlotLock(input.productDir, input.slot, () => {
    const record = readSlotRecordUnlocked(input.productDir, input.slot);
    if (
      !record ||
      (record.state !== "ambiguous" && record.state !== "failed_before_acceptance") ||
      record.replayDisposition === "non_replayable"
    ) {
      throw new Error(`invalid slot reconciliation for slot ${input.slot}: ${record?.state || "missing"} -> failed_before_acceptance`);
    }
    if (record.providerTaskId) {
      throw new Error(`ambiguous slot ${input.slot} has provider task id ${record.providerTaskId}; reconcile the task instead`);
    }
    return transitionSlotUnlocked(input.productDir, input.slot, ["ambiguous", "failed_before_acceptance"], "failed_before_acceptance", {
      reason: cleanText(requireNonEmpty(input.reason, "reason")),
      replayDisposition: "replayable"
    });
  });
}

export function reconcileAmbiguousPaidImageProviderFailure(
  input: ReconcileAmbiguousPaidImageProviderFailureInput
): PaidImageSlotRecord {
  if (!isSafeProviderTaskId(input.providerTaskId)) {
    throw new Error("providerTaskId must be a bounded safe scalar");
  }
  validateSlotRange(input.productDir, input.slot);
  return withSlotLock(input.productDir, input.slot, () => {
    const record = readSlotRecordUnlocked(input.productDir, input.slot);
    if (!record || record.state !== "ambiguous") {
      throw new Error(`invalid slot reconciliation for slot ${input.slot}: ${record?.state || "missing"} -> failed_after_acceptance`);
    }
    if (record.providerTaskId !== input.providerTaskId) {
      throw new Error(`provider task id mismatch for ambiguous slot ${input.slot}`);
    }
    if (!/provider task failed|failed provider task|explicit provider.*fail|legacy ambiguous/i.test(input.reason)) {
      throw new Error(`provider failure reconciliation reason must state the explicit provider failure evidence`);
    }
    return transitionSlotUnlocked(input.productDir, input.slot, ["ambiguous"], "failed_after_acceptance", {
      reason: cleanText(requireNonEmpty(input.reason, "reason"))
    });
  });
}

export function recordPaidImageCompleted(input: RecordPaidImageCompletedInput): PaidImageSlotRecord {
  if (!fs.statSync(input.sourceFile).isFile()) {
    throw new Error(`completed paid image source is not a file: ${input.sourceFile}`);
  }
  if (input.providerTaskId !== undefined && !isSafeProviderTaskId(input.providerTaskId)) {
    throw new Error("providerTaskId must be a bounded safe scalar");
  }
  inspectDecodedImageFile(input.sourceFile);
  const sourceDigest = sha256File(input.sourceFile);
  validateSlotRange(input.productDir, input.slot);
  return withSlotLock(input.productDir, input.slot, () => {
    const record = readSlotRecordUnlocked(input.productDir, input.slot);
    if (record?.state === "completed") {
      const sameProviderTask = Boolean(input.providerTaskId) && record.providerTaskId === input.providerTaskId;
      const storedResultIsValid = Boolean(
        record.resultFile &&
          record.resultDigest &&
          fs.existsSync(record.resultFile) &&
          sha256File(record.resultFile) === record.resultDigest &&
          isFullyDecodableImageFile(record.resultFile)
      );
      if (sameProviderTask && !storedResultIsValid) {
        // A provider task may have reached completed while its result transport was truncated.
        // Re-polling the same accepted task is safe; replace only its invalid local evidence.
      } else if (!sameProviderTask || !storedResultIsValid || sourceDigest !== record.resultDigest) {
        throw new Error(`conflicting completed terminal evidence for paid image slot ${input.slot}`);
      } else {
        return record;
      }
    }
    const rejectedResultRecovery = record?.state === "failed_after_acceptance" && input.rejectedResultRecovery &&
      record.reason === input.rejectedResultRecovery.expectedFailureReason && record.replayDisposition !== "non_replayable";
    if (!record || (record.state !== "submitted" && record.state !== "completed" && !rejectedResultRecovery)) {
      throw new Error(`invalid slot transition for slot ${input.slot}: ${record?.state || "missing"} -> completed`);
    }
    if (input.providerTaskId && record.providerTaskId !== input.providerTaskId) {
      throw new Error(`provider task id mismatch for completed slot ${input.slot}`);
    }
    const resultFile = path.join(input.productDir, "results", `${String(input.slot).padStart(2, "0")}.png`);
    const tempResult = `${resultFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
    let tempResultFd: number | undefined;
    try {
      fs.copyFileSync(input.sourceFile, tempResult, fs.constants.COPYFILE_EXCL);
      tempResultFd = fs.openSync(tempResult, "r");
      fs.fsyncSync(tempResultFd);
      fs.closeSync(tempResultFd);
      tempResultFd = undefined;
      fs.renameSync(tempResult, resultFile);
      fsyncDirectory(path.dirname(resultFile));
    } finally {
      if (tempResultFd !== undefined) {
        fs.closeSync(tempResultFd);
      }
      if (fs.existsSync(tempResult)) {
        fs.unlinkSync(tempResult);
      }
    }
    return transitionSlotUnlocked(input.productDir, input.slot, rejectedResultRecovery ? ["failed_after_acceptance"] : ["submitted", "completed"], "completed", {
      resultFile,
      resultDigest: sha256File(resultFile),
      ...(rejectedResultRecovery ? { reason: cleanText(requireNonEmpty(input.rejectedResultRecovery?.reason || "", "reason")) } : {})
    });
  });
}

export function recordPaidImageRecoveredFromExistingResult(
  input: RecordPaidImageRecoveredFromExistingResultInput
): PaidImageSlotRecord {
  validateSlotRange(input.productDir, input.targetSlot);
  validateSlotRange(input.productDir, input.sourceSlot);
  if (input.targetSlot === input.sourceSlot) {
    throw new Error("operator-approved paid image recovery requires different source and target slots");
  }
  const reason = cleanText(requireNonEmpty(input.reason, "reason"));
  const source = readSlotRecord(input.productDir, input.sourceSlot);
  if (
    !source ||
    source.state !== "completed" ||
    !source.resultFile ||
    !source.resultDigest ||
    !fs.existsSync(source.resultFile) ||
    sha256File(source.resultFile) !== source.resultDigest ||
    !isFullyDecodableImageFile(source.resultFile)
  ) {
    throw new Error(`operator-approved paid image recovery source slot ${input.sourceSlot} is not a valid completed result`);
  }
  const sourceResultFile = source.resultFile;
  const sourceResultDigest = source.resultDigest;
  return withSlotLock(input.productDir, input.targetSlot, () => {
    const target = readSlotRecordUnlocked(input.productDir, input.targetSlot);
    if (!target || target.state !== "failed_after_acceptance") {
      throw new Error(
        `operator-approved paid image recovery target slot ${input.targetSlot} must be failed_after_acceptance, got ${target?.state || "missing"}`
      );
    }
    if (target.replayDisposition === "non_replayable" || isUnsafePaidImageReplayReason(target.reason || "")) {
      throw new Error(`operator-approved paid image recovery target slot ${input.targetSlot} has unsafe terminal evidence`);
    }
    const resultFile = path.join(input.productDir, "results", `${String(input.targetSlot).padStart(2, "0")}.png`);
    const tempResult = `${resultFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
    let tempResultFd: number | undefined;
    try {
      fs.copyFileSync(sourceResultFile, tempResult, fs.constants.COPYFILE_EXCL);
      tempResultFd = fs.openSync(tempResult, "r");
      fs.fsyncSync(tempResultFd);
      fs.closeSync(tempResultFd);
      tempResultFd = undefined;
      fs.renameSync(tempResult, resultFile);
      fsyncDirectory(path.dirname(resultFile));
    } finally {
      if (tempResultFd !== undefined) fs.closeSync(tempResultFd);
      if (fs.existsSync(tempResult)) fs.unlinkSync(tempResult);
    }
    return transitionSlotUnlocked(input.productDir, input.targetSlot, ["failed_after_acceptance"], "completed", {
      providerTaskId: undefined,
      providerResponseSummary: undefined,
      resultFile,
      resultDigest: sha256File(resultFile),
      resultProvenance: {
        kind: "operator_approved_existing_result",
        sourceSlot: input.sourceSlot,
        sourceResultDigest,
        reason
      },
      reason
    });
  });
}

export function recordPaidImageAmbiguous(input: RecordPaidImageAmbiguousInput): PaidImageSlotRecord {
  const gatewayEvidence = input.responseEvidenceFile && input.responseStatus
    ? persistPaidImageGatewayEvidence({
        productDir: input.productDir, slot: input.slot,
        sourceFile: input.responseEvidenceFile, httpStatus: input.responseStatus
      })
    : undefined;
  return transitionSlot(input.productDir, input.slot, ["reserved", "submitted"], "ambiguous", {
    reason: cleanText(requireNonEmpty(input.reason, "reason")),
    providerResponseSummary: providerResponseSummary(input.providerResponse),
    ...(input.replayDisposition ? { replayDisposition: input.replayDisposition } : {}),
    ...(gatewayEvidence ? { gatewayEvidence } : {})
  });
}

export function attachPaidImageGatewayEvidence(input: {
  productDir: string; slot: number; responseEvidenceFile: string; responseStatus: number;
}): PaidImageSlotRecord {
  validateSlotRange(input.productDir, input.slot);
  return withSlotLock(input.productDir, input.slot, () => {
    const record = readSlotRecordUnlocked(input.productDir, input.slot);
    if (!record || record.state !== "ambiguous" || record.gatewayEvidence) {
      throw new Error(`slot ${input.slot} cannot attach legacy gateway evidence in state ${record?.state || "missing"}`);
    }
    const gatewayEvidence = persistPaidImageGatewayEvidence({
      productDir: input.productDir, slot: input.slot,
      sourceFile: input.responseEvidenceFile, httpStatus: input.responseStatus
    });
    const next = { ...record, gatewayEvidence };
    atomicWriteJson(slotFile(input.productDir, input.slot), next);
    return validateSlotRecord(next, input.slot);
  });
}

export function recordPaidImageFailedBeforeAcceptance(input: RecordPaidImageFailedBeforeAcceptanceInput): PaidImageSlotRecord {
  return transitionSlot(input.productDir, input.slot, ["reserved"], "failed_before_acceptance", {
    reason: cleanText(requireNonEmpty(input.reason, "reason")),
    ...(input.replayDisposition ? { replayDisposition: input.replayDisposition } : {})
  });
}

export function isPaidImageRechargeQuotaRejection(reason: string): boolean {
  return /HTTP\s*403/i.test(reason)
    && /insufficient_user_quota|用户额度不足|pre_consume_token_quota_failed/i.test(reason);
}

export function approvePaidImageRechargeRetry(
  input: ApprovePaidImageRechargeRetryInput
): PaidImageSlotRecord {
  validateSlotRange(input.productDir, input.slot);
  return withSlotLock(input.productDir, input.slot, () => {
    const record = readSlotRecordUnlocked(input.productDir, input.slot);
    const originalReason = record?.reason || "";
    const explicitQuotaRejection = isPaidImageRechargeQuotaRejection(originalReason);
    if (
      !record
      || record.state !== "failed_before_acceptance"
      || record.replayDisposition !== "non_replayable"
      || record.providerTaskId
      || record.providerResponseSummary
      || !explicitQuotaRejection
    ) {
      throw new Error(`paid image slot ${input.slot} is not recharge-recoverable`);
    }
    const at = new Date().toISOString();
    const approvalReason = cleanText(requireNonEmpty(input.reason, "reason"));
    const { replayDisposition: _discardedDisposition, ...withoutDisposition } = record;
    const next: PaidImageSlotRecord = {
      ...withoutDisposition,
      reason: "operator-approved no-acceptance fixed-slot retry",
      updatedAt: at,
      audit: [
        ...record.audit,
        { state: "failed_before_acceptance", at, reason: approvalReason }
      ]
    };
    atomicWriteJson(slotFile(input.productDir, input.slot), next);
    return validateSlotRecord(next, input.slot);
  });
}

export function recordPaidImageFailedAfterAcceptance(input: RecordPaidImageFailedAfterAcceptanceInput): PaidImageSlotRecord {
  if (input.providerTaskId !== undefined && !isSafeProviderTaskId(input.providerTaskId)) {
    throw new Error("providerTaskId must be a bounded safe scalar");
  }
  const reason = cleanText(requireNonEmpty(input.reason, "reason"));
  const responseSummary = providerResponseSummary(input.providerResponse);
  validateSlotRange(input.productDir, input.slot);
  return withSlotLock(input.productDir, input.slot, () => {
    const record = readSlotRecordUnlocked(input.productDir, input.slot);
    if (record?.state === "failed_after_acceptance") {
      const sameProviderTask = Boolean(input.providerTaskId) && record.providerTaskId === input.providerTaskId;
      if (
        !sameProviderTask ||
        record.reason !== reason ||
        record.replayDisposition !== input.replayDisposition ||
        !isDeepStrictEqual(record.providerResponseSummary, responseSummary)
      ) {
        throw new Error(`conflicting failed terminal evidence for paid image slot ${input.slot}`);
      }
      return record;
    }
    const completedResultIsInvalid = record?.state === "completed" &&
      record.providerTaskId === input.providerTaskId && !isPaidImageCompletedResultValid(record, sha256File);
    if (!record || (record.state !== "submitted" && !completedResultIsInvalid)) {
      throw new Error(
        `invalid slot transition for slot ${input.slot}: ${record?.state || "missing"} -> failed_after_acceptance`
      );
    }
    if (input.providerTaskId && record.providerTaskId !== input.providerTaskId) {
      throw new Error(`provider task id mismatch for failed slot ${input.slot}`);
    }
    return transitionSlotUnlocked(input.productDir, input.slot, ["submitted", "completed"], "failed_after_acceptance", {
      reason,
      providerResponseSummary: responseSummary,
      ...(input.replayDisposition ? { replayDisposition: input.replayDisposition } : {})
    });
  });
}
export function invalidateCompletedPaidImageSlot(input: { productDir: string; slot: number; expectedPromptDigest: string; expectedResultDigest: string; reason: string }): PaidImageSlotRecord {
  validateSlotRange(input.productDir, input.slot);
  return withSlotLock(input.productDir, input.slot, () => {
    const record = readSlotRecordUnlocked(input.productDir, input.slot);
    if (!record || record.state !== "completed" || record.promptDigest !== input.expectedPromptDigest || record.resultDigest !== input.expectedResultDigest) throw new Error(`completed paid-image slot ${input.slot} failed closed invalidation checks`);
    return transitionSlotUnlocked(input.productDir, input.slot, ["completed"], "failed_after_acceptance", { reason: cleanText(requireNonEmpty(input.reason, "reason")), resultFile: undefined, resultDigest: undefined, resultProvenance: undefined });
  });
}
function scanPaidImageProductLedger(
  productDir: string,
  expectedIdentity?: PaidImageLedgerExpectedIdentity
): PaidImageLedgerAuditInspection {
  const product = readProductLedger(productDir, expectedIdentity);
  const summary: PaidImageLedgerSummary = {
    expectedSlotCount: product.expectedSlotCount,
    missing: product.expectedSlotCount,
    reserved: 0,
    submitted: 0,
    completed: 0,
    failedBeforeAcceptance: 0,
    failedAfterAcceptance: 0,
    ambiguous: 0
  };
  const errors: PaidImageLedgerArtifactIntegrityIssue[] = [];
  for (const file of fs.readdirSync(path.join(productDir, "slots"))) {
    const match = /^(\d+)\.json$/.exec(file);
    if (!match) {
      if (!file.endsWith(".lock")) {
        throw new Error(`invalid paid image slot ledger file: ${file}`);
      }
      continue;
    }
    const slot = Number(match[1]);
    if (slot < 1 || slot > product.expectedSlotCount) {
      throw new Error(`paid image slot ${slot} is outside expected range 1-${product.expectedSlotCount}`);
    }
    if (file !== `${String(slot).padStart(2, "0")}.json`) {
      throw new Error(`noncanonical paid image slot ledger file: ${file}`);
    }
    const record = readSlotRecord(productDir, slot);
    if (!record) {
      throw new Error(`paid image slot ${slot} disappeared while summarizing ledger`);
    }
    if (record.state === "failed_before_acceptance") {
      summary.missing -= 1;
      summary.failedBeforeAcceptance += 1;
    } else if (record.state === "failed_after_acceptance") {
      summary.missing -= 1;
      summary.failedAfterAcceptance += 1;
    } else if (record.state === "completed") {
      let resultIsValid = false;
      try {
        const resultsDir = path.join(path.resolve(productDir), "results");
        const canonicalResultFile = path.join(resultsDir, `${String(record.slot).padStart(2, "0")}.png`);
        const resultsStat = fs.lstatSync(resultsDir);
        const resultStat = fs.lstatSync(canonicalResultFile);
        const realProductDir = fs.realpathSync(path.resolve(productDir));
        const realResultsDir = fs.realpathSync(resultsDir);
        resultIsValid = Boolean(
          record.resultFile === canonicalResultFile &&
          resultsStat.isDirectory() &&
          !resultsStat.isSymbolicLink() &&
          resultStat.isFile() &&
          !resultStat.isSymbolicLink() &&
          realResultsDir === path.join(realProductDir, "results") &&
          fs.realpathSync(canonicalResultFile) === path.join(realResultsDir, `${String(record.slot).padStart(2, "0")}.png`) &&
          record.resultDigest &&
          sha256File(canonicalResultFile) === record.resultDigest &&
          isFullyDecodableImageFile(canonicalResultFile)
        );
      } catch {
        resultIsValid = false;
      }
      if (!resultIsValid) {
        errors.push({
          code: "completed_result_missing_or_invalid",
          slot: record.slot,
          message: `completed paid image result is missing or invalid for slot ${record.slot}`
        });
        continue;
      }
      summary.missing -= 1;
      summary.completed += 1;
    } else {
      summary.missing -= 1;
      summary[record.state] += 1;
    }
  }
  return { summary, errors };
}

export function summarizePaidImageProductLedger(productDir: string): PaidImageLedgerSummary;
export function summarizePaidImageProductLedger(productDir: string, mode: "audit"): PaidImageLedgerAuditInspection;
export function summarizePaidImageProductLedger(
  productDir: string,
  mode: "audit",
  expectedIdentity: PaidImageLedgerExpectedIdentity
): PaidImageLedgerAuditInspection;
export function summarizePaidImageProductLedger(
  productDir: string,
  mode?: "audit",
  expectedIdentity?: PaidImageLedgerExpectedIdentity
): PaidImageLedgerSummary | PaidImageLedgerAuditInspection {
  const inspected = scanPaidImageProductLedger(productDir, expectedIdentity);
  if (mode === "audit") {
    return inspected;
  }
  if (inspected.errors.length > 0) {
    throw new Error(inspected.errors[0].message);
  }
  return inspected.summary;
}
export function inspectPaidImageProductLedgerForAudit(productDir: string): PaidImageLedgerAuditInspection {
  return summarizePaidImageProductLedger(productDir, "audit");
}
