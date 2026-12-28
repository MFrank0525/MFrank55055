import {
  isMainImageCollageRejectionReason,
  resolveMainImageCollageRetry
} from "./main-image-collage-action.js";
import type { PaidImageSlotRecord } from "./paid-image-submission-ledger.js";

export const imageServiceWaitCeilingMs = 3 * 60 * 1000;
export const videosBase64AcceptedTaskPollCeilingMs = 30 * 60 * 1000;

// Configured values deliberately normalize to the project's fixed 30-minute paid-task safety contract.
export function resolveVideosBase64AcceptedTaskPollCeilingMs(_configuredMaxPollMs: number | undefined): number {
  return videosBase64AcceptedTaskPollCeilingMs;
}

export function resolveImageDownloadTimeoutMs(requestTimeoutMs: number | undefined): number {
  return Math.max(30000, requestTimeoutMs || 180000);
}

export function resolveImageGenerationRequestDeadlineMs(requestTimeoutMs: number | undefined): number {
  return Math.max(60000, resolveImageDownloadTimeoutMs(requestTimeoutMs) + 30000);
}

export type OpenAiCompatibleImageMode = "videos-base64";

export function resolveOpenAiCompatibleImageMode(
  configuredMode: unknown,
  apiUrl: string
): OpenAiCompatibleImageMode {
  let endpoint: URL;
  try {
    endpoint = new URL(apiUrl);
  } catch {
    throw new Error("OpenAI-compatible image generation requires mode videos-base64 and a valid /v1/videos apiUrl.");
  }
  const pathname = endpoint.pathname;
  if (
    configuredMode !== "videos-base64" ||
    (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") ||
    !endpoint.hostname ||
    endpoint.username ||
    endpoint.password ||
    pathname !== "/v1/videos" ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error("OpenAI-compatible image generation requires mode videos-base64 and a credential-free http(s) apiUrl ending exactly in /v1/videos.");
  }
  return "videos-base64";
}

export function resolveVideosBase64SubmitTimeoutMs(
  requestTimeoutMs: number | undefined,
  maxPollMs: number | undefined
): number {
  const projectPollCeilingMs = 180000;
  return Math.min(projectPollCeilingMs, Math.max(resolveImageDownloadTimeoutMs(requestTimeoutMs), maxPollMs || projectPollCeilingMs));
}

export function resolveVideosBase64SubmitConcurrency(_configuredConcurrency: number | undefined): number {
  // Paid POST acceptance is deliberately single-flight. Polling and downloads remain concurrent,
  // so this removes the duplicate-charge ambiguity window without serializing image generation.
  return 1;
}

export interface PaidImageSubmitCircuit {
  isOpen(): boolean;
  reason(): string;
  trip(reason: string): void;
  reset(): void;
}

export function createPaidImageSubmitCircuit(): PaidImageSubmitCircuit {
  let firstReason = "";
  return {
    isOpen: () => Boolean(firstReason),
    reason: () => firstReason,
    trip: (reason: string) => {
      if (!firstReason) firstReason = String(reason || "paid submit acceptance became ambiguous");
    },
    reset: () => {
      firstReason = "";
    }
  };
}

export interface PaidImageLedgerFailureSummary {
  expectedSlotCount: number;
  missing: number;
  reserved: number;
  submitted: number;
  completed: number;
  failedBeforeAcceptance: number;
  failedAfterAcceptance: number;
  ambiguous: number;
}

export type PaidImageLedgerFailureDisposition = "safety_block" | "retryable_external_wait" | "none";

export function resolvePaidImageLedgerFailureDisposition(
  summary: PaidImageLedgerFailureSummary
): PaidImageLedgerFailureDisposition {
  if (summary.ambiguous > 0 || summary.reserved > 0) {
    return "safety_block";
  }
  if (summary.submitted > 0) {
    return "retryable_external_wait";
  }
  return "none";
}

export function resolveMissingFixedImageIndexes(existingIndexes: number[], expectedCount: number): number[] {
  const existing = new Set(existingIndexes.filter((index) => Number.isInteger(index) && index >= 1 && index <= expectedCount));
  return Array.from({ length: expectedCount }, (_, index) => index + 1).filter((index) => !existing.has(index));
}

export interface ImageGenerationTransportRetryPolicy {
  maxRetries: number;
  delayMs: number[];
}

export interface ImageGenerationHttpRetryPolicyInput {
  status: number;
  responseText: string;
  configuredMaxRetries: number | undefined;
}

export interface ImageGenerationHttpRetryPolicy {
  maxRetries: number;
  delayMs: number[];
  reason:
    | "http_transient"
    | "provider_resource_overloaded"
    | "provider_gateway_unavailable"
    | "provider_upstream_failed"
    | "provider_upstream_forbidden"
    | "submit_acceptance_ambiguous";
}

export interface ImageGenerationEndpointProbe {
  status?: number;
  statusText?: string;
  errorName?: string;
  errorMessage?: string;
  errorCauseCode?: string;
}

export interface ImageGenerationEndpointProbeEvaluation {
  passed: boolean;
  issue: string;
  startAction: "continue" | "block";
}

export function formatImageGenerationTransportError(error: unknown): string {
  const detail = error && typeof error === "object"
    ? error as { name?: string; message?: string; cause?: { code?: string; message?: string } }
    : { name: "Error", message: String(error) };
  const name = String(detail.name || "Error").trim() || "Error";
  const message = String(detail.message || "unknown transport error").trim() || "unknown transport error";
  const causeCode = String(detail.cause?.code || "").trim();
  const causeMessage = String(detail.cause?.message || "").trim().slice(0, 500);
  return `${name}: ${message}` +
    (causeCode ? `; cause=${causeCode}` : "") +
    (causeMessage && causeMessage !== message ? `; detail=${causeMessage}` : "");
}

export function providerExplicitlyProvesNoPaidTaskAccepted(status: number, responseText: string): boolean {
  return (
    [400, 401, 403, 404, 405, 422].includes(status) ||
    submitFailureResponseProvesNoPaidTaskAccepted(responseText) ||
    /invalid request|validation failed|unsupported parameter|unknown parameter|authentication failed|unauthorized|forbidden/i.test(
      responseText
    )
  );
}

export function isDirectStructuredModelUnavailableNoAcceptanceResponse(message: string): boolean {
  const jsonStart = message.indexOf("{");
  if (jsonStart < 0) {
    return false;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(message.slice(jsonStart).trim());
  } catch {
    return false;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return false;
  }
  const root = payload as Record<string, unknown>;
  if (Object.keys(root).some((key) => key !== "error")) {
    return false;
  }
  const error = root.error;
  if (!error || typeof error !== "object" || Array.isArray(error)) {
    return false;
  }
  const detail = error as Record<string, unknown>;
  return (
    String(detail.code || "").trim().toLowerCase() === "model_not_found" &&
    /No available channel|no available channel|没有可用.*通道|无可用.*通道/i.test(String(detail.message || ""))
  );
}

function submitFailureResponseProvesNoPaidTaskAccepted(message: string): boolean {
  const unavailableModel =
    /model_not_found|No available channel|no available channel|没有可用.*通道|无可用.*通道/i.test(message);
  return (
    (/fail_to_fetch_task/i.test(message) && unavailableModel) ||
    isDirectStructuredModelUnavailableNoAcceptanceResponse(message)
  );
}

export function submitTransportFailureProvesNoPaidTaskAccepted(message: string): boolean {
  return /^paid_submit_circuit_open_before_post(?:[:\s]|$)/iu.test(message);
}

export function isUnconfirmedPaidSubmitTransportFailure(message: string): boolean {
  return !submitTransportFailureProvesNoPaidTaskAccepted(message) &&
    /fetch failed|failed to fetch|network.*failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket|request exceeded hard deadline|AbortError|aborted|submit transport failed/iu.test(message);
}

export function requiresSubmissionReconciliation(record: PaidImageSlotRecord): boolean {
  if (record.state !== "failed_before_acceptance" || record.providerTaskId ||
      record.providerResponseSummary || !isUnconfirmedPaidSubmitTransportFailure(record.reason || "")) return false;
  const transitions = record.audit.map((entry) => entry.state);
  const reconciled = record.replayDisposition === "replayable" &&
    transitions.lastIndexOf("ambiguous") > transitions.lastIndexOf("reserved");
  return !reconciled;
}

export function awaitingOriginalProviderTask(record: PaidImageSlotRecord): boolean {
  return record.state === "failed_after_acceptance" && Boolean(record.providerTaskId) &&
    /^videos-base64 accepted task stayed queued\/pending beyond /iu.test(record.reason || "");
}

export function resolveImageGenerationTransportRetryPolicy(configuredMaxRetries: number | undefined): ImageGenerationTransportRetryPolicy {
  const maxRetries = Math.max(8, Number.isFinite(configuredMaxRetries || NaN) ? Number(configuredMaxRetries) : 0);
  const delayMs = Array.from({ length: maxRetries }, (_, index) => Math.min(45000, 3000 * Math.pow(2, index)));
  return { maxRetries, delayMs };
}

export function resolveImageGenerationHttpRetryPolicy(input: ImageGenerationHttpRetryPolicyInput): ImageGenerationHttpRetryPolicy {
  const longDelayMs = [60000, 90000, 120000, 180000, 180000, 180000, 180000, 180000];
  const longMaxRetries = Math.max(8, Number.isFinite(input.configuredMaxRetries || NaN) ? Number(input.configuredMaxRetries) : 0);
  if (/upstream access forbidden|access forbidden|please contact administrator|permission denied|forbidden/i.test(input.responseText)) {
    return {
      maxRetries: 0,
      delayMs: [],
      reason: "provider_upstream_forbidden"
    };
  }
  if (/system_memory_overloaded|memory overloaded|resource[_ -]?overloaded|server overloaded/i.test(input.responseText)) {
    return {
      maxRetries: longMaxRetries,
      delayMs: longDelayMs,
      reason: "provider_resource_overloaded"
    };
  }
  if ([502, 503, 504, 520, 521, 522, 523, 524].includes(input.status)) {
    return {
      maxRetries: longMaxRetries,
      delayMs: longDelayMs,
      reason: "provider_gateway_unavailable"
    };
  }
  if (
    /do[_ -]?request[_ -]?failed|upstream[_ -]?error|upstream.*failed/i.test(input.responseText) ||
    (
      input.status === 400 &&
      /<title>\s*400\s+Bad\s+Request\s*<\/title>/i.test(input.responseText) &&
      /(?:openresty|nginx)/i.test(input.responseText)
    )
  ) {
    return {
      maxRetries: longMaxRetries,
      delayMs: longDelayMs,
      reason: "provider_upstream_failed"
    };
  }
  const maxRetries = Math.max(0, input.configuredMaxRetries ?? 3);
  return {
    maxRetries,
    delayMs: Array.from({ length: maxRetries }, (_, index) => 3000 * (index + 1)),
    reason: "http_transient"
  };
}

export function resolvePaidImageSubmitHttpRetryPolicy(
  input: ImageGenerationHttpRetryPolicyInput
): ImageGenerationHttpRetryPolicy {
  const policy = resolveImageGenerationHttpRetryPolicy(input);
  if (policy.maxRetries === 0 || providerExplicitlyProvesNoPaidTaskAccepted(input.status, input.responseText)) {
    return policy;
  }
  return {
    maxRetries: 0,
    delayMs: [],
    reason: "submit_acceptance_ambiguous"
  };
}

export function evaluateImageGenerationEndpointProbe(input: ImageGenerationEndpointProbe): ImageGenerationEndpointProbeEvaluation {
  if (typeof input.status === "number") {
    return { passed: true, issue: "", startAction: "continue" };
  }
  const errorName = input.errorName || "Error";
  const errorMessage = input.errorMessage || "unknown error";
  const cause = input.errorCauseCode ? `; cause=${input.errorCauseCode}` : "";
  return {
    passed: false,
    issue: `Image generation endpoint is not reachable from this Node runtime: ${errorName}: ${errorMessage}${cause}`,
    startAction: "continue"
  };
}

export type PolicyPromptRetryInput = {
  responseOk: boolean;
  responseText: string;
};

export function shouldRetryImageGenerationWithPolicyPrompt(input: PolicyPromptRetryInput): boolean {
  return !input.responseOk && /content[_ -]?policy|policy[_ -]?violation|safety|unsafe|moderation|violat/i.test(input.responseText);
}

export function shouldKeepPaidImagePolicyCompatiblePrompt(input: {
  failureReason: string;
  recordedPromptDigest: string;
  originalPromptDigest: string;
  policyCompatiblePromptDigest: string;
}): boolean {
  return (
    /content[_ -]?policy|policy[_ -]?violation|safety|unsafe|moderation|violat|违规|安全策略|内容策略/i.test(
      input.failureReason
    ) ||
    Boolean(
      input.recordedPromptDigest &&
        input.recordedPromptDigest !== input.originalPromptDigest &&
        input.recordedPromptDigest === input.policyCompatiblePromptDigest
    )
  );
}

export function isPaidImagePolicyCompatibilityReason(reason: string): boolean {
  return /content[_ -]?policy|policy[_ -]?violation|safety|unsafe|moderation|violat|违规|安全策略|防护准则|内容安全|安全审核|内容策略|内容政策|未通过.{0,8}审核|提示(?:词|语|或参考媒体|或图片)?.{0,12}可能违反/i.test(
    reason
  );
}

export function isAcceptedPaidImageTaskTimeoutReason(reason: string): boolean {
  const hasTimeout =
    /task_timeout|timeout|timed out|did not finish within|queued\/pending beyond|accepted provider task (?:expired|missing)|status endpoint returned HTTP 404|task[_ -]?not[_ -]?found|任务(?:已)?过期|任务不存在|超时/i.test(
      reason
    );
  const hasAcceptedTaskContext = /provider task failed|accepted (?:provider )?task|submitted provider task/i.test(reason);
  return hasTimeout && hasAcceptedTaskContext;
}

export function shouldReplaceAcceptedPaidImageAfterResultDeliveryExhausted(input: {
  taskCompleted: boolean;
  resultUrlStatus?: number;
  contentStatus?: number;
  contentRetriesExhausted: boolean;
  resultUrlArtifactInvalid?: boolean;
  contentArtifactInvalid?: boolean;
}): boolean {
  return (
    input.taskCompleted &&
    input.contentRetriesExhausted &&
    (
      (
        input.resultUrlStatus === 404 &&
        [502, 503, 504, 520, 521, 522, 523, 524].includes(Number(input.contentStatus || 0))
      ) ||
      (input.resultUrlArtifactInvalid === true && input.contentArtifactInvalid === true)
    )
  );
}

export function shouldFallbackToAuthenticatedTaskContent(message: string): boolean {
  return /HTTP\s+404\b|full decode validation|image artifact.*decode|image file is truncated/i.test(message);
}

function isPaidImageSubmitStageUncertaintyReason(reason: string): boolean {
  const hasStrongUncertainty =
    /response.*ambiguous|(?:missing|before|without|did not include).*task id|task id.*(?:missing|not received|not returned)/i.test(
      reason
    );
  if (hasStrongUncertainty) {
    return true;
  }
  if (/submitted provider task/i.test(reason)) {
    return false;
  }
  return (
    /\bsubmission\b|\bsubmitting\b/i.test(reason) ||
    /\bsubmit\b.*(?:request|response|failed|failure|ambiguous)|(?:request|response|failed|failure|ambiguous).*\bsubmit\b/i.test(
      reason
    )
  );
}

export function isUnsafePaidImageReplayReason(reason: string): boolean {
  const normalizedReason = (reason || "").replace(/[_-]+/g, " ");
  if (normalizedReason.trim().toLowerCase() === "[redacted]") {
    return true;
  }
  const providerProvedNoAcceptance =
    /fail to fetch task/i.test(normalizedReason) ||
    /\bprovider log no acceptance reconciled\b/i.test(normalizedReason);
  const authorizationFailure =
    /HTTP\s*(?:401|403)\b|invalid api key|api key invalid|authentication failed|authentication error|unauthenticated|unauthorized|permission denied|access forbidden|upstream forbidden/i.test(
      normalizedReason
    );
  const visualNonFinancialContext = /\bwhite balance\b|\bunbalanced\b|\baccreditation watermark\b/i.test(normalizedReason);
  const balanceOrQuotaFailure =
    !visualNonFinancialContext &&
    /\binsufficient\s+(?:account\s+)?(?:balance|credit|quota)\b|\b(?:balance|credit|quota)\b(?:\s+\w+){0,3}\s+(?:insufficient|exceeded|exhausted|depleted)\b|\bquota\s+(?:limit\s+)?(?:exceeded|exhausted|depleted)\b/i.test(
      normalizedReason
    );
  const financialFailure =
    balanceOrQuotaFailure || /\bbilling\b|\bpayment required\b|\brate limit\b|余额|欠费|充值/i.test(normalizedReason);
  return (
    (!providerProvedNoAcceptance && isPaidImageSubmitStageUncertaintyReason(reason)) ||
    authorizationFailure ||
    /\busage limit(?: exceeded| reached)?\b|\blimit (?:exceeded|reached)\b|\binsufficient funds\b/i.test(
      normalizedReason
    ) ||
    financialFailure
  );
}

export function isUnsafePaidImageReplayPayload(payload: unknown): boolean {
  const evidenceKeys = new Set([
    "code",
    "errorcode",
    "message",
    "error",
    "errors",
    "status",
    "statuscode",
    "state",
    "data",
    "detail",
    "details",
    "description",
    "errordescription"
  ]);
  const numericAuthorizationKeys = new Set(["status", "state", "code", "errorcode", "statuscode"]);
  const evidence: string[] = [];
  let visitedNodes = 0;
  let traversalIncomplete = false;
  const visit = (value: unknown, depth: number, key: string): void => {
    if (depth > 8 || visitedNodes >= 128) {
      traversalIncomplete = true;
      return;
    }
    visitedNodes += 1;
    if (value === null || value === undefined) {
      return;
    }
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (evidenceKeys.has(normalizedKey)) {
        evidence.push(
          numericAuthorizationKeys.has(normalizedKey) && (value === 401 || value === 403)
            ? `HTTP ${value}`
            : String(value)
        );
      }
      return;
    }
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        if (depth + 1 > 8 || visitedNodes >= 128) {
          traversalIncomplete = true;
          break;
        }
        visit(value[index], depth + 1, key);
      }
      return;
    }
    if (typeof value === "object") {
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        return;
      }
      for (const nestedKey in value as Record<string, unknown>) {
        if (!Object.prototype.hasOwnProperty.call(value, nestedKey)) {
          continue;
        }
        if (depth + 1 > 8 || visitedNodes >= 128) {
          traversalIncomplete = true;
          break;
        }
        visit((value as Record<string, unknown>)[nestedKey], depth + 1, nestedKey);
      }
    }
  };
  visit(payload, 0, "data");
  return traversalIncomplete || isUnsafePaidImageReplayReason(evidence.join("\n"));
}

export function resolvePaidImageProviderTimeoutRetry(input: {
  failureReason: string;
  audit: Array<{ state?: string; at?: string; reason?: string }>;
  recordedPromptDigest: string;
  policyCompatiblePromptDigest: string;
  nowMs: number;
  timeoutThreshold?: number;
  cooldownMs?: number;
}): { usePolicyCompatiblePrompt: boolean; deferMs: number } {
  const timeoutThreshold = Math.max(1, input.timeoutThreshold ?? 2);
  const cooldownMs = Math.min(imageServiceWaitCeilingMs, Math.max(0, input.cooldownMs ?? imageServiceWaitCeilingMs));
  const timeoutFailures = input.audit.filter(
    (entry) => entry.state === "failed_after_acceptance" && isAcceptedPaidImageTaskTimeoutReason(entry.reason || "")
  );
  const repeatedTimeout =
    isAcceptedPaidImageTaskTimeoutReason(input.failureReason) && timeoutFailures.length >= timeoutThreshold;
  if (!repeatedTimeout) {
    return {
      usePolicyCompatiblePrompt:
        Boolean(input.recordedPromptDigest) && input.recordedPromptDigest === input.policyCompatiblePromptDigest,
      deferMs: 0
    };
  }
  const alreadyPolicyCompatible =
    Boolean(input.recordedPromptDigest) && input.recordedPromptDigest === input.policyCompatiblePromptDigest;
  const latestFailureMs = Math.max(
    ...timeoutFailures.map((entry) => Date.parse(entry.at || "")).filter((value) => Number.isFinite(value)),
    0
  );
  return {
    // A generic provider timeout is availability evidence, not content-policy
    // evidence. Preserve a historically compatible prompt if the slot already
    // owns one, but never authorize a digest change from timeout alone.
    usePolicyCompatiblePrompt: alreadyPolicyCompatible,
    deferMs: Math.max(0, latestFailureMs + cooldownMs - input.nowMs)
  };
}

export function isAcceptedPaidImageTaskServiceAvailabilityReason(reason: string): boolean {
  const acceptedTaskContext = /provider task failed|videos-base64 task .* failed/i.test(reason);
  const explicitServiceFailure =
    /"category"\s*:\s*"service"/i.test(reason) ||
    /"code"\s*:\s*"service_error"/i.test(reason) ||
    /服务异常/.test(reason);
  const explicitUpstreamAvailabilityFailure =
    /"code"\s*:\s*"upstream_error"/i.test(reason) &&
    (/"message"\s*:\s*"Internet Error[，,]?请耐心等待[！!]?"/i.test(reason) ||
      /"message"\s*:\s*"exit"/i.test(reason));
  const explicitCapacityShortage =
    /"code"\s*:\s*"video_generation_failed"/i.test(reason) &&
    /"message"\s*:\s*"服务资源暂时不足，请稍后重试"/i.test(reason);
  return (
    acceptedTaskContext &&
    (explicitServiceFailure || explicitUpstreamAvailabilityFailure || explicitCapacityShortage) &&
    !isUnsafePaidImageReplayReason(reason)
  );
}

export function resolvePaidImageProviderServiceRetry(input: {
  failureReason: string;
  audit: Array<{ state?: string; at?: string; reason?: string }>;
  nowMs: number;
}): { deferMs: number } {
  if (!isAcceptedPaidImageTaskServiceAvailabilityReason(input.failureReason)) {
    return { deferMs: 0 };
  }
  const serviceFailures = input.audit.filter(
    (entry) =>
      entry.state === "failed_after_acceptance" &&
      isAcceptedPaidImageTaskServiceAvailabilityReason(entry.reason || "")
  );
  const failureCount = Math.max(1, serviceFailures.length);
  const cooldownMs = Math.min(6 * 60 * 60 * 1000, imageServiceWaitCeilingMs * 2 ** (failureCount - 1));
  const latestFailureMs = Math.max(
    ...serviceFailures.map((entry) => Date.parse(entry.at || "")).filter((value) => Number.isFinite(value)),
    0
  );
  return {
    deferMs: Math.max(0, latestFailureMs + cooldownMs - input.nowMs)
  };
}

export function resolvePaidImageFixedSlotRecovery(input: {
  failureReason: string;
  audit: Array<{ state?: string; at?: string; reason?: string }>;
  recordedPromptDigest: string;
  policyCompatiblePromptDigest: string;
  nowMs: number;
}): {
  action: "retry_fixed_slot_now" | "defer_to_supervisor" | "bubble";
  usePolicyCompatiblePrompt: boolean;
  deferMs: number;
} {
  const failureReason = input.failureReason || "";
  if (/^videos-base64 accepted task stayed queued\/pending beyond /iu.test(failureReason)) {
    return { action: "bubble", usePolicyCompatiblePrompt: false, deferMs: 0 };
  }
  const unsafeReplay = isUnsafePaidImageReplayReason(failureReason);
  if (isMainImageCollageRejectionReason(failureReason) && !unsafeReplay) {
    const retry = resolveMainImageCollageRetry({ audit: input.audit });
    return {
      action: retry.retry ? "retry_fixed_slot_now" : "bubble",
      usePolicyCompatiblePrompt: false,
      deferMs: 0
    };
  }
  const irretrievableCompletedResult =
    /accepted provider task returned invalid image bytes from both result URL and authenticated content after completed status/i.test(
      failureReason
    );
  if (irretrievableCompletedResult && !unsafeReplay) {
    return {
      action: "retry_fixed_slot_now",
      usePolicyCompatiblePrompt: false,
      deferMs: 0
    };
  }
  if (isPaidImagePolicyCompatibilityReason(failureReason) && !unsafeReplay) {
    return { action: "bubble", usePolicyCompatiblePrompt: false, deferMs: 0 };
  }
  const explicitServiceAvailability = isAcceptedPaidImageTaskServiceAvailabilityReason(failureReason);
  if (explicitServiceAvailability && !unsafeReplay) {
    const serviceRetry = resolvePaidImageProviderServiceRetry(input);
    return serviceRetry.deferMs > 0
      ? {
          action: "defer_to_supervisor",
          usePolicyCompatiblePrompt: false,
          deferMs: serviceRetry.deferMs
        }
      : {
          action: "retry_fixed_slot_now",
          usePolicyCompatiblePrompt: false,
          deferMs: 0
        };
  }
  const explicitAcceptedTaskTimeout = isAcceptedPaidImageTaskTimeoutReason(failureReason);
  if (!explicitAcceptedTaskTimeout || unsafeReplay) {
    return { action: "bubble", usePolicyCompatiblePrompt: false, deferMs: 0 };
  }

  const timeoutRetry = resolvePaidImageProviderTimeoutRetry(input);
  const usePolicyCompatiblePrompt =
    timeoutRetry.usePolicyCompatiblePrompt ||
    (Boolean(input.recordedPromptDigest) && input.recordedPromptDigest === input.policyCompatiblePromptDigest);
  return timeoutRetry.deferMs > 0
    ? {
        action: "defer_to_supervisor",
        usePolicyCompatiblePrompt,
        deferMs: timeoutRetry.deferMs
      }
    : {
        action: "retry_fixed_slot_now",
        usePolicyCompatiblePrompt,
        deferMs: 0
      };
}
