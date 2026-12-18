import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertSquareMainImageProviderConfig,
  buildImageEditPromptFromWord,
  generateMainImageAssets,
  formatVideosBase64ProviderFailureReason,
  observeVideosBase64AcceptedTask,
  sanitizeImageGenerationProviderErrorText,
  settleConcurrentWork,
  writeImageGenerationTextLog,
  resolveLatestSubmittedPaidImageAuditTimestampMs,
  shouldAllowPaidImagePolicyCompatibilityIdentityTransition,
  summarizeVideosBase64PaidResumePlan
} from "../dist/src/autolist/main-image-assets.js";
import { buildMainImageProductionPrompt } from "../dist/src/autolist/main-image-visual-direction-rules.js";
import {
  providerExplicitlyProvesNoPaidTaskAccepted,
  submitTransportFailureProvesNoPaidTaskAccepted,
  resolveImageGenerationHttpRetryPolicy,
  resolvePaidImageSubmitHttpRetryPolicy,
  resolveOpenAiCompatibleImageMode,
  resolvePaidImageLedgerFailureDisposition,
  resolveMissingFixedImageIndexes,
  resolveVideosBase64SubmitConcurrency,
  createPaidImageSubmitCircuit,
  resolveVideosBase64AcceptedTaskPollCeilingMs,
  resolveVideosBase64SubmitTimeoutMs,
  isPaidImagePolicyCompatibilityReason,
  isUnsafePaidImageReplayPayload,
  isUnsafePaidImageReplayReason,
  resolvePaidImageProviderTimeoutRetry,
  resolvePaidImageProviderServiceRetry,
  resolvePaidImageFixedSlotRecovery,
  shouldFallbackToAuthenticatedTaskContent,
  shouldReplaceAcceptedPaidImageAfterResultDeliveryExhausted
} from "../dist/src/autolist/image-generation-rules.js";
import {
  initializePaidImageProductLedger,
  recordPaidImageAmbiguous,
  recordPaidImageCompleted,
  recordPaidImageFailedAfterAcceptance,
  recordPaidImageFailedBeforeAcceptance,
  reconcileAmbiguousPaidImageNoAcceptance,
  recordPaidImageSubmitted,
  reservePaidImageSlot,
  sha256File,
  sha256Text
} from "../dist/src/autolist/paid-image-submission-ledger.js";
import { writeSimpleWordDocument } from "../dist/src/autolist/docx-lite.js";
import { getShopSpecs } from "../dist/src/autolist/shop-rules.js";
import {
  hasCanonicalProviderRuleItem,
  hasProviderArtifactPersistenceRuleItem
} from "./markdown-provider-contract.mjs";

const source = [
  "src/autolist/main-image-provider-action.ts",
  "src/autolist/main-image-assets.ts",
  "src/autolist/image-provider-error-boundaries.ts",
  "src/autolist/videos-base64-reference.ts"
]
  .map((file) => fs.readFileSync(file, "utf8")).join("\n");
const configSource = fs.readFileSync("src/autolist/config.ts", "utf8");
const orchestratorSource = fs.readFileSync("src/autolist/orchestrator.ts", "utf8");
const typesSource = fs.readFileSync("src/autolist/types.ts", "utf8");
const imageGenerationRulesSource = fs.readFileSync("src/autolist/image-generation-rules.ts", "utf8");
const example = JSON.parse(fs.readFileSync("input/image-generation.config.videos-base64.example.json", "utf8"));
const ruleDoc = fs.readFileSync("docs/auto-listing/steps/03-main-image-generation.md", "utf8");
const stabilityChecklist = fs.readFileSync("docs/auto-listing/stability-checklist.md", "utf8");

const exactObservedPolicyFailure = 'provider task failed: {"code":"video_generation_failed","message":"您的提示词或参考媒体可能违反了我们的防护准则，请更改提示词和媒体"}';
assert.equal(
  isPaidImagePolicyCompatibilityReason(exactObservedPolicyFailure),
  true,
  "The provider's exact Chinese 防护准则 rejection must enter one fixed-slot policy-compatible retry"
);
assert.doesNotMatch(source, /buildPolicyCompatibleImageEditPrompt|内容策略兼容降级提示词模板/,
  "Provider policy rejection must never replace the fixed Feishu/本地千问 prompt structure with a neutral fallback");

assert.doesNotMatch(
  source,
  /if \(attempt > 0 \|\| !fs\.existsSync\(productDir\)\) \{\s*break;/,
  "The final bounded submit attempt must still reconcile complete no-acceptance logs before deferring"
);
assert.match(
  source,
  /reconcileStrictProviderLogOutcome[\s\S]*attempt > 0[\s\S]*retry after 180000ms/,
  "A second proven no-acceptance wave must leave replayable slots and defer through the supervisor instead of stopping on ambiguous state"
);

const canonicalProviderRuleItem =
  "- 主图唯一 provider family 是 OpenAI-compatible，模型固定为 gpt-image-2，模式固定为 videos-base64，接口精确为 /v1/videos，不存在其他 provider 或兼容入口。";
const scatteredCanonicalKeywords = [
  "- 主图唯一 provider family 是 OpenAI-compatible。",
  "- 模型固定为 gpt-image-2。",
  "- 模式固定为 videos-base64。",
  "- 接口精确为 /v1/videos。",
  "- 不存在其他 provider 或兼容入口。"
].join("\n");
assert.equal(hasCanonicalProviderRuleItem(canonicalProviderRuleItem), true);
assert.equal(
  hasCanonicalProviderRuleItem(scatteredCanonicalKeywords),
  false,
  "scattered canonical-provider keywords must not satisfy one bounded rule item"
);
assert.equal(
  hasCanonicalProviderRuleItem(
    "- 主图规则启用；标题唯一 provider 是 OpenAI-compatible；导出模型固定为 gpt-image-2；健康检查模式固定为 videos-base64；视频接口精确为 /v1/videos；禁止其他 provider 或替代入口。"
  ),
  false,
  "canonical keywords owned by competing subsystems must not accumulate into an image-provider contract"
);
assert.equal(
  hasCanonicalProviderRuleItem(
    "- 主图使用唯一文件名；provider 是 OpenAI-compatible，模型 gpt-image-2，模式 videos-base64，路径 /v1/videos。"
  ),
  false,
  "generic filename uniqueness must not satisfy sole-provider semantics"
);
assert.equal(
  hasCanonicalProviderRuleItem(
    "- 主图唯一 provider 是 OpenAI-compatible，模型 gpt-image-2，模式 videos-base64，路径 /v1/videos，但 provider 可更换。"
  ),
  false,
  "a rule item with provider contradictions must not satisfy the canonical contract"
);
assert.equal(
  hasCanonicalProviderRuleItem(
    "- 主图唯一 provider 是 Foo；OpenAI-compatible provider 已禁用；模型固定为 gpt-image-2；模式固定为 videos-base64；接口精确为 /v1/videos；禁止其他 provider 或替代入口。"
  ),
  false,
  "a wrong sole provider plus a disabled canonical provider must not accumulate into a valid contract"
);
assert.equal(
  hasCanonicalProviderRuleItem(
    "- 主图唯一 provider 是 OpenAI-compatible；模型固定为 gpt-image-2；模式固定为 videos-base64；接口精确为 /v1/videos；禁止其他 provider 或替代入口；模型不得为 gpt-image-2。"
  ),
  false,
  "a local negation of a canonical field must invalidate an otherwise affirmative contract"
);
const artifactPersistenceRuleItem =
  "- 每个 slot 的 provider task ID、提交响应 response-XX.json 和状态响应 response-XX-status-N.json 必须持久化。";
const scatteredArtifactKeywords = [
  "- 每个 slot 有 provider task ID。",
  "- 提交响应是 response-XX.json。",
  "- 状态响应是 response-XX-status-N.json。",
  "- 所有证据必须持久化。"
].join("\n");
assert.equal(hasProviderArtifactPersistenceRuleItem(artifactPersistenceRuleItem), true);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(scatteredArtifactKeywords),
  false,
  "scattered artifact keywords must not satisfy one bounded persistence rule item"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(
    "- provider task ID 不保存，提交响应 response-XX.json 和状态响应 response-XX-status-N.json 必须持久化。"
  ),
  false,
  "a negated task-ID persistence predicate must fail the artifact contract"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(
    "- provider task ID 必须保存，response-XX.json 和 response-XX-status-N.json must not be persisted."
  ),
  false,
  "negated response persistence must fail the artifact contract"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(
    "- provider task ID、response-XX.json、response-XX-status-N.json 仅列出；截图必须保存。"
  ),
  false,
  "persistence of an unrelated artifact must not satisfy the provider artifact contract"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(
    "- provider task ID、response-XX.json、response-XX-status-N.json 已列出，截图必须保存。"
  ),
  false,
  "screenshot persistence after a Chinese comma must not persist the provider artifact list"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(
    "- provider task ID, response-XX.json, and response-XX-status-N.json are listed while screenshots are persisted."
  ),
  false,
  "screenshot persistence after an adversative must not persist the provider artifact list"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(
    "- provider task ID、response-XX.json、response-XX-status-N.json 已列出，审计日志必须保存。"
  ),
  false,
  "persistence of a new Chinese audit-log subject must not persist the provider artifact list"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(
    "- provider task ID, response-XX.json, and response-XX-status-N.json are listed, audit logs must be persisted."
  ),
  false,
  "persistence of a new English audit-log subject must not persist the provider artifact list"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(
    "- 审计日志必须保存，provider task ID、response-XX.json、response-XX-status-N.json 仅列出。"
  ),
  false,
  "prior audit-log persistence must not persist a subsequently listed artifact list"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(
    "- 截图必须持久化，provider task ID、response-XX.json、response-XX-status-N.json 仅供检查。"
  ),
  false,
  "prior screenshot persistence must not persist artifacts provided only for inspection"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(
    "- Screenshots are persisted, provider task ID, response-XX.json, and response-XX-status-N.json are listed for inspection."
  ),
  false,
  "prior English screenshot persistence must not persist a listed artifact set"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(
    "- provider task ID、提交响应 response-XX.json 和状态响应 response-XX-status-N.json 均必须持久化；provider task ID 不得持久化。"
  ),
  false,
  "a negative duplicate for one required artifact must invalidate the whole persistence item"
);

function readTextTree(rootDir) {
  return fs
    .readdirSync(rootDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
}

assert.equal(example.mode, "videos-base64");
assert.equal(example.apiUrl.endsWith("/v1/videos"), true);
assert.equal(example.size, "1024x1024");
assert.equal(example.videoMetadata.aspect_ratio, "1:1");
assert.doesNotThrow(() => assertSquareMainImageProviderConfig(example));
assert.throws(
  () => assertSquareMainImageProviderConfig({ size: "1024x1536", videoMetadata: { aspect_ratio: "3:4" } }),
  /size must be 1024x1024/,
  "portrait config copied from another project must fail closed before any paid request"
);
assert.throws(
  () => assertSquareMainImageProviderConfig({ size: "1024x1024", videoMetadata: { aspect_ratio: "3:4" } }),
  /aspect_ratio must be 1:1/,
  "conflicting metadata must fail closed before any paid request"
);
assert.equal(example.submitConcurrency, 2);
assert.equal(example.timeoutMs, 180000);
assert.equal(example.maxPollMs, 30 * 60 * 1000);
assert.equal(example.acceptedQueueStaleMs, 30 * 60 * 1000);
assert.equal(resolveVideosBase64AcceptedTaskPollCeilingMs(undefined), 30 * 60 * 1000);
assert.equal(resolveVideosBase64AcceptedTaskPollCeilingMs(3 * 60 * 1000), 30 * 60 * 1000);
assert.equal(resolveVideosBase64AcceptedTaskPollCeilingMs(60 * 60 * 1000), 30 * 60 * 1000);
const resumedEvents = [];
const resumedPayload = { status: "completed", id: "resumed-task" };
const resumedOutcome = await observeVideosBase64AcceptedTask({
  resumed: true,
  pollIntervalMs: 1000,
  submittedAtMs: 0,
  ceilingMs: 100,
  sleep: async () => resumedEvents.push("sleep"),
  query: async () => {
    resumedEvents.push("query");
    return resumedPayload;
  },
  now: () => 100,
  succeeded: (payload) => payload.status === "completed",
  failed: (payload) => payload.status === "failed"
});
assert.deepEqual(resumedEvents, ["query"], "a resumed task must query immediately without an initial sleep");
assert.equal(resumedOutcome.kind, "success");
assert.strictEqual(resumedOutcome.payload, resumedPayload);

const newTaskEvents = [];
const newTaskOutcome = await observeVideosBase64AcceptedTask({
  resumed: false,
  pollIntervalMs: 1000,
  submittedAtMs: 0,
  ceilingMs: 100,
  sleep: async () => newTaskEvents.push("sleep"),
  query: async () => {
    newTaskEvents.push("query");
    return { status: "completed" };
  },
  now: () => 100,
  succeeded: (payload) => payload.status === "completed",
  failed: (payload) => payload.status === "failed"
});
assert.deepEqual(newTaskEvents, ["sleep", "query"], "a newly submitted task must sleep once before its first query");
assert.equal(newTaskOutcome.kind, "success");

const ceilingSuccessPayload = { status: "completed", marker: "final-success" };
const ceilingSuccess = await observeVideosBase64AcceptedTask({
  resumed: true,
  pollIntervalMs: 1,
  submittedAtMs: 0,
  ceilingMs: 100,
  sleep: async () => {},
  query: async () => ceilingSuccessPayload,
  now: () => 100,
  succeeded: (payload) => payload.status === "completed",
  failed: (payload) => payload.status === "failed"
});
assert.equal(ceilingSuccess.kind, "success", "a final queried success at the ceiling must win over stale classification");
assert.strictEqual(ceilingSuccess.payload, ceilingSuccessPayload);

const ceilingFailurePayload = { status: "failed", marker: "final-failure" };
const ceilingFailure = await observeVideosBase64AcceptedTask({
  resumed: true,
  pollIntervalMs: 1,
  submittedAtMs: 0,
  ceilingMs: 100,
  sleep: async () => {},
  query: async () => ceilingFailurePayload,
  now: () => 100,
  succeeded: (payload) => payload.status === "completed",
  failed: (payload) => payload.status === "failed"
});
assert.equal(ceilingFailure.kind, "failure", "a final queried explicit failure at the ceiling must win over stale classification");
assert.strictEqual(ceilingFailure.payload, ceilingFailurePayload);

const ceilingPendingPayload = { status: "pending", marker: "final-evidence" };
const ceilingPending = await observeVideosBase64AcceptedTask({
  resumed: true,
  pollIntervalMs: 1,
  submittedAtMs: 0,
  ceilingMs: 100,
  sleep: async () => {},
  query: async () => ceilingPendingPayload,
  now: () => 100,
  succeeded: (payload) => payload.status === "completed",
  failed: (payload) => payload.status === "failed"
});
assert.equal(ceilingPending.kind, "stale", "a final queued/pending status at the ceiling must become stale");
assert.strictEqual(ceilingPending.payload, ceilingPendingPayload, "stale outcome must carry the exact final queried evidence");

for (const [label, timing] of [
  ["zero poll interval", { pollIntervalMs: 0 }],
  ["negative ceiling", { ceilingMs: -1 }],
  ["nonfinite poll interval", { pollIntervalMs: Number.POSITIVE_INFINITY }],
  ["nonfinite submitted time", { submittedAtMs: Number.NaN }]
]) {
  await assert.rejects(
    () =>
      observeVideosBase64AcceptedTask({
        resumed: true,
        pollIntervalMs: 1,
        submittedAtMs: 0,
        ceilingMs: 100,
        sleep: async () => {
          throw new Error("invalid timing must fail before sleep");
        },
        query: async () => {
          throw new Error("invalid timing must fail before query");
        },
        now: () => 0,
        succeeded: () => false,
        failed: () => false,
        ...timing
      }),
    /positive finite|finite/i,
    `${label} must fail fast`
  );
}
await assert.rejects(
  () =>
    observeVideosBase64AcceptedTask({
      resumed: true,
      pollIntervalMs: 1,
      submittedAtMs: 0,
      ceilingMs: 100,
      sleep: async () => {
        throw new Error("invalid now must fail before sleep");
      },
      query: async () => {
        throw new Error("invalid now must fail before query");
      },
      now: () => Number.NEGATIVE_INFINITY,
      succeeded: () => false,
      failed: () => false
    }),
  /now.*finite/i,
  "a nonfinite clock value must fail fast"
);

assert.equal(
  shouldAllowPaidImagePolicyCompatibilityIdentityTransition({
    recordedRequestDigest: "original-request",
    recordedPromptDigest: "original-prompt",
    originalRequestDigest: "original-request",
    originalPromptDigest: "original-prompt"
  }),
  true,
  "an exact original request and prompt identity may transition to the compatibility identity"
);
assert.equal(
  shouldAllowPaidImagePolicyCompatibilityIdentityTransition({
    recordedRequestDigest: "request-changed-by-model-size-source-or-extra",
    recordedPromptDigest: "original-prompt",
    originalRequestDigest: "original-request",
    originalPromptDigest: "original-prompt"
  }),
  false,
  "matching the original prompt alone must not bypass a changed request identity"
);
assert.equal(
  shouldAllowPaidImagePolicyCompatibilityIdentityTransition({
    recordedRequestDigest: "original-request",
    recordedPromptDigest: "different-prompt",
    originalRequestDigest: "original-request",
    originalPromptDigest: "original-prompt"
  }),
  false,
  "a mismatched prompt identity must not authorize the compatibility transition"
);
const submittedFallbackMs = Date.parse("2026-06-18T03:00:00.000Z");
assert.equal(
  resolveLatestSubmittedPaidImageAuditTimestampMs(
    [
      { state: "submitted", at: "2026-06-18T02:00:00.000Z" },
      { state: "submitted", at: "2026-06-18T01:00:00.000Z" },
      { state: "reserved", at: "2026-06-18T02:30:00.000Z" }
    ],
    submittedFallbackMs
  ),
  Date.parse("2026-06-18T02:00:00.000Z"),
  "out-of-order submitted audit entries must use the maximum valid timestamp"
);
assert.equal(
  resolveLatestSubmittedPaidImageAuditTimestampMs(
    [
      { state: "submitted", at: "invalid" },
      { state: "submitted", at: "2026-06-18T01:30:00.000Z" }
    ],
    submittedFallbackMs
  ),
  Date.parse("2026-06-18T01:30:00.000Z"),
  "invalid submitted timestamps must be ignored"
);
const repeatedProviderTimeoutAudit = [
  { state: "failed_after_acceptance", at: "2026-06-18T01:00:00.000Z", reason: "provider task failed: 失败了超时 请重试" },
  { state: "failed_after_acceptance", at: "2026-06-18T01:20:00.000Z", reason: "provider task failed: timed out" },
  { state: "failed_after_acceptance", at: "2026-06-18T01:40:00.000Z", reason: "provider task failed: 失败了超时 请重试" }
];
const twoProviderTimeoutAudit = repeatedProviderTimeoutAudit.slice(0, 2);
assert.deepEqual(
  resolvePaidImageFixedSlotRecovery({
    failureReason: 'provider task failed: {"code":"upstream_error","message":"非常抱歉，该提示可能违反了我们的内容政策。如果你认为此判断有误，请重试或修改提示语。"}',
    audit: [
      {
        state: "failed_after_acceptance",
        at: "2026-09-18T11:16:19.911Z",
        reason: 'provider task failed: {"code":"upstream_error","message":"非常抱歉，该提示可能违反了我们的内容政策。如果你认为此判断有误，请重试或修改提示语。"}'
      }
    ],
    recordedPromptDigest: "original-digest",
    policyCompatiblePromptDigest: "policy-digest",
    feishuPromptRevisionVerified: true,
    nowMs: Date.parse("2026-09-18T11:16:20.000Z")
  }),
  { action: "retry_fixed_slot_now", usePolicyCompatiblePrompt: false, deferMs: 0 },
  "A provider policy rejection may retry only with a verified changed Feishu source and freshly regenerated本地千问prompt"
);
assert.deepEqual(
  resolvePaidImageFixedSlotRecovery({
    failureReason: 'provider task failed: {"message":"提示词未通过内容安全审核，请修改后重试"}',
    audit: [{
      state: "failed_after_acceptance",
      at: "2026-09-18T11:16:19.911Z",
      reason: 'provider task failed: {"message":"提示词未通过内容安全审核，请修改后重试"}'
    }],
    recordedPromptDigest: "policy-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-09-18T11:16:20.000Z")
  }),
  { action: "bubble", usePolicyCompatiblePrompt: false, deferMs: 0 },
  "An unchanged prompt rejected by moderation must require a new Feishu source revision instead of a neutral fallback"
);
assert.deepEqual(
  resolvePaidImageFixedSlotRecovery({
    failureReason: 'provider task failed: {"code":"task_timeout","message":"任务失败，超时5分钟"}',
    audit: [
      {
        state: "failed_after_acceptance",
        at: "2026-06-18T01:00:00.000Z",
        reason: 'provider task failed: {"code":"task_timeout","message":"任务失败，超时5分钟"}'
      }
    ],
    recordedPromptDigest: "original-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-06-18T01:01:00.000Z")
  }),
  { action: "retry_fixed_slot_now", usePolicyCompatiblePrompt: false, deferMs: 0 },
  "A first explicit provider task timeout must retry only its fixed slot in the current child process"
);
assert.deepEqual(
  resolvePaidImageFixedSlotRecovery({
    failureReason: "provider task failed: videos-base64 task task_dead did not finish within 180000ms.",
    audit: [
      {
        state: "failed_after_acceptance",
        at: "2026-06-18T01:00:00.000Z",
        reason: "provider task failed: videos-base64 task task_dead did not finish within 180000ms."
      }
    ],
    recordedPromptDigest: "original-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-06-18T01:01:00.000Z")
  }),
  { action: "retry_fixed_slot_now", usePolicyCompatiblePrompt: false, deferMs: 0 },
  "A videos-base64 poll timeout must be treated as an accepted-task timeout and retry only that fixed slot"
);
assert.deepEqual(
  resolvePaidImageFixedSlotRecovery({
    failureReason: "videos-base64 accepted task stayed queued/pending beyond 1800000ms; retrying fixed slot 11.",
    audit: [
      {
        state: "failed_after_acceptance",
        at: "2026-07-14T06:40:00.000Z",
        reason: "videos-base64 accepted task stayed queued/pending beyond 1800000ms; retrying fixed slot 11."
      }
    ],
    recordedPromptDigest: "policy-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-07-14T06:44:00.000Z")
  }),
  { action: "retry_fixed_slot_now", usePolicyCompatiblePrompt: true, deferMs: 0 }
);
assert.deepEqual(
  resolvePaidImageFixedSlotRecovery({
    failureReason: "submitted provider task timed out after 1800000ms",
    audit: [
      {
        state: "failed_after_acceptance",
        at: "2026-07-14T06:40:00.000Z",
        reason: "submitted provider task timed out after 1800000ms"
      }
    ],
    recordedPromptDigest: "original-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-07-14T06:44:00.000Z")
  }),
  { action: "retry_fixed_slot_now", usePolicyCompatiblePrompt: false, deferMs: 0 }
);
for (const failureReason of [
  "provider task failed: invalid image",
  "provider task failed: permission denied",
  "provider task failed: insufficient balance",
  "submit response was ambiguous after timeout",
  "videos-base64 submit failed with HTTP 504: upstream request timeout",
  "videos-base64 submit response was not JSON: timeout",
  'videos-base64 response did not include task id: {"message":"timeout"}',
  "provider task failed: invalid_api_key after timeout",
  "provider task failed: authentication failed after timeout",
  "provider task failed: usage limit exceeded after timeout",
  "provider task failed: payment required after timeout",
  "request timed out while submitting to provider",
  "provider task submission timed out before task id was received",
  "provider task failed: authentication_error after timeout",
  "provider task failed: unauthenticated after timeout",
  "provider task failed: api_key_invalid after timeout",
  "provider task failed: usage_limit_exceeded after timeout",
  "provider task failed: payment_required after timeout",
  "submitted provider task response was ambiguous after timeout",
  "submitted provider task timed out before task id was received"
]) {
  assert.deepEqual(
    resolvePaidImageFixedSlotRecovery({
      failureReason,
      audit: [],
      recordedPromptDigest: "original-digest",
      policyCompatiblePromptDigest: "policy-digest",
      nowMs: Date.parse("2026-06-18T01:01:00.000Z")
    }),
    { action: "bubble", usePolicyCompatiblePrompt: false, deferMs: 0 },
    `Unsafe or non-timeout provider failure must not be locally replayed: ${failureReason}`
  );
}
assert.deepEqual(
  resolvePaidImageProviderTimeoutRetry({
    failureReason: "provider task failed: 失败了超时 请重试",
    audit: twoProviderTimeoutAudit,
    recordedPromptDigest: "original-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-06-18T01:21:00.000Z")
  }),
  { usePolicyCompatiblePrompt: false, deferMs: 2 * 60 * 1000 },
  "Two accepted provider timeouts must open the fixed-slot cooldown without changing the original prompt"
);
assert.deepEqual(
  resolvePaidImageProviderTimeoutRetry({
    failureReason: "provider task failed: videos-base64 task task_dead did not finish within 180000ms.",
    audit: [
      {
        state: "failed_after_acceptance",
        at: "2026-06-18T01:00:00.000Z",
        reason: "videos-base64 accepted task stayed queued/pending beyond 180000ms; retrying fixed slot 8."
      },
      {
        state: "failed_after_acceptance",
        at: "2026-06-18T01:20:00.000Z",
        reason: "provider task failed: videos-base64 task task_dead did not finish within 180000ms."
      }
    ],
    recordedPromptDigest: "original-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-06-18T01:21:00.000Z")
  }),
  { usePolicyCompatiblePrompt: false, deferMs: 2 * 60 * 1000 },
  "Queued/pending stale expiry plus poll timeout must open the cooldown while preserving the original prompt"
);
assert.deepEqual(
  resolvePaidImageFixedSlotRecovery({
    failureReason: "provider task failed: timed out",
    audit: repeatedProviderTimeoutAudit,
    recordedPromptDigest: "policy-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-06-18T01:41:00.000Z")
  }),
  { action: "defer_to_supervisor", usePolicyCompatiblePrompt: true, deferMs: 2 * 60 * 1000 },
  "A policy-compatible fixed slot that still times out must defer with a cooldown capped at the project three-minute ceiling"
);
const repeatedProviderServiceErrorAudit = [
  {
    state: "failed_after_acceptance",
    at: "2026-07-28T18:43:00.000Z",
    reason:
      'provider task failed: {"code":"service_error","message":"任务处理失败","error":{"category":"service","code":"service_error","type":"服务异常","message":"任务处理失败","retryable":false}}'
  },
  {
    state: "failed_after_acceptance",
    at: "2026-07-28T18:46:00.000Z",
    reason:
      'provider task failed: {"code":"service_error","message":"任务处理失败","error":{"category":"service","code":"service_error","type":"服务异常","message":"任务处理失败","retryable":false}}'
  }
];
const repeatedProviderInternetErrorAudit = [
  {
    state: "failed_after_acceptance",
    at: "2026-08-21T01:50:00.000Z",
    reason:
      'provider task failed: {"code":"upstream_error","message":"exit","error":{"code":"upstream_error","message":"exit"}}'
  },
  {
    state: "failed_after_acceptance",
    at: "2026-08-21T02:05:00.000Z",
    reason:
      'provider task failed: {"code":"upstream_error","message":"Internet Error，请耐心等待！","error":{"code":"upstream_error","message":"Internet Error，请耐心等待！"}}'
  }
];
const repeatedProviderCapacityShortageAudit = Array.from({ length: 12 }, (_, index) => ({
  state: "failed_after_acceptance",
  at: new Date(Date.parse("2026-10-15T21:33:00.000Z") + index * 60_000).toISOString(),
  reason:
    'provider task failed: {"code":"video_generation_failed","message":"服务资源暂时不足，请稍后重试","error":{"code":"video_generation_failed","message":"服务资源暂时不足，请稍后重试"}}'
}));
assert.deepEqual(
  resolvePaidImageFixedSlotRecovery({
    failureReason: repeatedProviderCapacityShortageAudit.at(-1).reason,
    audit: repeatedProviderCapacityShortageAudit,
    recordedPromptDigest: "original-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-10-15T21:45:00.000Z")
  }),
  { action: "defer_to_supervisor", usePolicyCompatiblePrompt: false, deferMs: 6 * 60 * 60 * 1000 - 60 * 1000 },
  "Repeated accepted video_generation_failed capacity shortages must open the six-hour fixed-slot circuit"
);
assert.deepEqual(
  resolvePaidImageFixedSlotRecovery({
    failureReason: repeatedProviderInternetErrorAudit[1].reason,
    audit: repeatedProviderInternetErrorAudit,
    recordedPromptDigest: "original-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-08-21T02:06:00.000Z")
  }),
  { action: "defer_to_supervisor", usePolicyCompatiblePrompt: false, deferMs: 5 * 60 * 1000 },
  "Accepted upstream Internet Error/exit failures must share the fixed-slot availability circuit without changing prompt identity"
);
assert.deepEqual(
  resolvePaidImageProviderServiceRetry({
    failureReason: repeatedProviderServiceErrorAudit[1].reason,
    audit: repeatedProviderServiceErrorAudit,
    nowMs: Date.parse("2026-07-28T18:47:00.000Z")
  }),
  { deferMs: 5 * 60 * 1000 },
  "Repeated accepted provider service errors must exponentially cool down instead of immediately resubmitting paid work"
);
assert.deepEqual(
  resolvePaidImageFixedSlotRecovery({
    failureReason: repeatedProviderServiceErrorAudit[1].reason,
    audit: repeatedProviderServiceErrorAudit,
    recordedPromptDigest: "original-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-07-28T18:47:00.000Z")
  }),
  { action: "defer_to_supervisor", usePolicyCompatiblePrompt: false, deferMs: 5 * 60 * 1000 },
  "Explicit service_error failures must open a fixed-slot circuit and preserve prompt identity"
);
assert.deepEqual(
  resolvePaidImageProviderServiceRetry({
    failureReason: repeatedProviderServiceErrorAudit[1].reason,
    audit: Array.from({ length: 12 }, (_, index) => ({
      state: "failed_after_acceptance",
      at: new Date(Date.parse("2026-07-28T12:00:00.000Z") + index * 60_000).toISOString(),
      reason: repeatedProviderServiceErrorAudit[1].reason
    })),
    nowMs: Date.parse("2026-07-28T12:12:00.000Z")
  }),
  { deferMs: 6 * 60 * 60 * 1000 - 60 * 1000 },
  "Persistent provider service outages must cap automatic paid retries at one attempt per six hours"
);
assert.deepEqual(
  resolvePaidImageProviderTimeoutRetry({
    failureReason: "provider task failed: 失败了超时 请重试",
    audit: repeatedProviderTimeoutAudit,
    recordedPromptDigest: "policy-digest",
    policyCompatiblePromptDigest: "policy-digest",
    nowMs: Date.parse("2026-06-18T01:41:00.000Z")
  }),
  { usePolicyCompatiblePrompt: true, deferMs: 2 * 60 * 1000 },
  "A historically policy-compatible slot that later times out must retain its identity and enter the fixed-slot cooldown"
);
assert.match(source, /mode\?: "videos-base64"/);
assert.match(source, /buildVideosBase64JsonBody/);
assert.match(source, /data:image\/\$\{mimeType\.split\("\/"\)\[1\]\};base64,/);
assert.match(source, /resolveVideosBase64TaskUrl/);
assert.match(source, /extractVideosBase64ResultUrl/);
assert.match(source, /\/content/);
assert.match(source, /recordPaidImageAmbiguous/);
assert.match(source, /recordPaidImageFailedAfterAcceptance/);
assert.match(source, /recordPaidImageFailedBeforeAcceptance/);
assert.match(source, /\[redacted base64 image data url\]/);
assert.match(source, /generateVideosBase64Image/);
assert.match(
  source,
  /generateVideosBase64ImageAttempt[\s\S]*const generateVideosBase64Image =[\s\S]*for \(;;\)[\s\S]*generateVideosBase64ImageAttempt\(absoluteImageIndex\)[\s\S]*resolvePaidImageSlotAction[\s\S]*retry_failed_after_acceptance[\s\S]*resolvePaidImageFixedSlotRecovery[\s\S]*retry_fixed_slot_now[\s\S]*retrying fixed paid slot/s,
  "An explicit accepted provider timeout must retry only the failed fixed slot inside the current child process"
);
assert.match(
  source,
  /resolveVideosBase64AcceptedTaskPollCeilingMs\(config\.acceptedQueueStaleMs\s*\?\?\s*config\.maxPollMs\)/,
  "acceptedQueueStaleMs must be read as the compatibility input before the fixed 30-minute safety normalization"
);
const pollBranchStart = source.indexOf('if (slotAction.action === "poll")');
const pollTaskAssignment = source.indexOf("taskId = slotAction.providerTaskId", pollBranchStart);
const firstStatusQuery = source.indexOf("fetchVideosBase64TaskWithTransportRetries(taskId, false", pollTaskAssignment);
const firstAcceptedFailure = source.indexOf("recordPaidImageFailedAfterAcceptance({", pollTaskAssignment);
assert.ok(pollBranchStart >= 0 && pollTaskAssignment > pollBranchStart, "polling must retain the persisted provider task ID");
assert.ok(firstStatusQuery > pollTaskAssignment, "resumed polling must reach a status query using the persisted task ID");
assert.ok(firstAcceptedFailure > firstStatusQuery, "resumed polling must query provider status before marking acceptance failure");
const persistedImmediateFlag = source.indexOf("queryPersistedTaskImmediately = true", pollTaskAssignment);
const persistedObservationMode = source.indexOf("resumed: queryPersistedTaskImmediately", persistedImmediateFlag);
assert.ok(
  persistedImmediateFlag > pollTaskAssignment && persistedObservationMode > persistedImmediateFlag && firstStatusQuery > persistedObservationMode,
  "persisted polling must select the no-initial-sleep path before its first provider status query"
);
const pollBranchEnd = source.indexOf('if (slotAction.action === "blocked_reserved"', pollBranchStart);
assert.doesNotMatch(
  source.slice(pollBranchStart, pollBranchEnd),
  /expireSubmittedPaidImageQueue/,
  "poll branch must never expire a submitted paid task before querying its provider status"
);
const pollingLoopStart = source.indexOf("export async function observeVideosBase64AcceptedTask");
const pollingLoopEnd = source.indexOf("function formatSlotList", pollingLoopStart);
const pollingLoop = source.slice(pollingLoopStart, pollingLoopEnd);
assert.ok(
  pollingLoop.indexOf("input.query(pollNo)") < pollingLoop.indexOf("const nowMs = input.now()"),
  "each accepted-task iteration must perform its final provider query before elapsed stale classification"
);
assert.ok(
  pollingLoop.indexOf("input.failed(payload)") < pollingLoop.indexOf("const nowMs = input.now()"),
  "queried provider failure must be handled before stale queued/pending classification"
);
assert.match(
  source.slice(firstStatusQuery, source.indexOf("const resultUrl =", firstStatusQuery)),
  /videos-base64 accepted task stayed queued\/pending beyond \$\{maxPollMs\}ms; retrying fixed slot \$\{ledgerSlot\}\.[\s\S]*providerResponse: statusPayload/,
  "ceiling failure must preserve final queued/pending provider evidence"
);
assert.match(source, /feishu_source_reselection_required/,
  "An unchanged provider-policy rejection must stop for Feishu source reselection and本地千问regeneration");
assert.match(
  source,
  /defer_to_supervisor[\s\S]*paid image provider circuit open for slot \$\{ledgerSlot\}; retry after \$\{recovery\.deferMs\}ms/s,
  "Only an opened fixed-slot provider circuit may defer the child back to the supervisor"
);
assert.match(source, /readVideosBase64SubmittedTask/);
assert.match(source, /resuming submitted videos-base64 task/);
assert.match(source, /providerSubmissionPerformed:\s*false/);
assert.match(source, /providerSubmissionPerformed:\s*true/);
assert.match(source, /materialized completed paid ledger result; no provider submission/);
assert.match(source, /initializePaidImageProductLedger/);
assert.match(source, /reservePaidImageSlot/);
assert.match(source, /resolvePaidImageSlotAction/);
assert.match(source, /recordPaidImageSubmitted/);
assert.match(source, /recordPaidImageCompleted/);
assert.match(source, /paid image ledger/i);
assert.match(source, /slotOffset/);
assert.match(source, /ledgerSlot/);
assert.match(source, /slotOffset: promptIndex \* options\.mainImageExpectedCount/);
assert.doesNotMatch(source, /slotOffset: imageIndex - 1/);
assert.match(source, /Promise\.allSettled\(work\)/);
assert.match(source, /settleConcurrentWork\(\s*videosBase64ImageIndexes\.map/s);
assert.match(source, /settleConcurrentWork\(\s*promptIndexes\.map/s);
assert.match(source, /reasons: \$\{reasons\.join\("\s*\|\s*"\)\}/);

const oversizedProviderFailure = JSON.stringify({
  code: "fail_to_fetch_task",
  message: JSON.stringify({
    status: "failed",
    error: {
      code: "image_too_large",
      message: "reference image exceeds 6 MB",
      request_body_b64: "A".repeat(14 * 1024 * 1024)
    }
  })
});
const boundedProviderFailure = sanitizeImageGenerationProviderErrorText(oversizedProviderFailure, "provider failure");
assert.match(boundedProviderFailure, /image_too_large/);
assert.match(boundedProviderFailure, /reference image exceeds 6 MB/);
assert.ok(boundedProviderFailure.length <= 2000, "provider failure text must stay bounded before it enters Error objects");
assert.ok(
  formatVideosBase64ProviderFailureReason(JSON.parse(oversizedProviderFailure)).length <= 1000,
  "nested provider failure summaries must never retain echoed request bodies"
);
const boundedProviderLog = path.join(os.tmpdir(), `bounded-provider-log-${process.pid}.json`);
writeImageGenerationTextLog(boundedProviderLog, oversizedProviderFailure);
assert.ok(fs.statSync(boundedProviderLog).size < 64 * 1024, "provider response logs must not persist echoed request bodies");
assert.doesNotMatch(fs.readFileSync(boundedProviderLog, "utf8"), /A{100}/);
fs.rmSync(boundedProviderLog, { force: true });
await assert.rejects(
  settleConcurrentWork(
    Array.from({ length: 20 }, (_, index) => Promise.reject(new Error(`slot ${index + 1}: ${"X".repeat(14 * 1024 * 1024)}`))),
    "oversized provider failures"
  ),
  (error) => error instanceof AggregateError && error.message.length <= 32 * 1024
);
assert.match(source, /prepareVideosBase64ReferenceImage/);
assert.match(source, /VIDEOS_BASE64_REFERENCE_MAX_BYTES/);
assert.doesNotMatch(source, /mode === "videos-base64"/, "current-only provider code must not retain obsolete mode branching");
assert.match(typesSource, /paidImageSubmissionLedgerDir\?: string/);
assert.match(configSource, /paidImageSubmissionLedgerDir: path\.resolve/);
assert.match(orchestratorSource, /paidImageSubmissionLedgerDir,\s*archiveMainImageDir,\s*enforceVisualQuality: true,\s*simulateOnly/s);
assert.doesNotMatch(orchestratorSource, /archiveProductNames/);
assert.match(orchestratorSource, /resolved\.input\.paidImageSubmissionLedgerDir,\s*resolved\.input\.simulateOnly/s);
assert.match(source, /rootDir: options\.paidImageSubmissionLedgerDir/);
assert.doesNotMatch(source, /rootDir: path\.join\(taskDir, "paid-image-ledger"\)/);
assert.doesNotMatch(source, /batchFingerprint: options\.feishuBatchFingerprint \|\| options\.taskId/);
assert.doesNotMatch(source, /recordId: options\.feishuRecordId \|\| options\.taskId/);
assert.match(source, /providerExplicitlyProvesNoPaidTaskAccepted/);
assert.match(source, /resolveVideosBase64SubmitTimeoutMs/);
assert.match(source, /sendVideosBase64SubmitWithProvenNoAcceptanceRetries/);
assert.match(
  source,
  /submitGate\.run\(async \(\) => \{[\s\S]*sendVideosBase64SubmitWithProvenNoAcceptanceRetries\(absoluteImageIndex, requestBody\)[\s\S]*\}\)/,
  "videos-base64 paid submit requests may retry only through the explicit no-acceptance policy"
);
assert.match(source, /requestedImageIndexes/);
assert.match(source, /resolveMissingFixedImageIndexes/);
assert.match(source, /requestedImageIndexes: missingLocalIndexes/);
assert.ok(
  source.indexOf("let paidReplayPreflightSummary") >= 0 &&
    source.indexOf("let paidReplayPreflightSummary") < source.indexOf("settleConcurrentWork(\n        promptIndexes.map"),
  "an existing ambiguous paid slot must be reconciled before any concurrent prompt round can submit another paid request"
);
assert.match(source, /summarizeVideosBase64PaidResumePlan/);
assert.match(source, /allowExistingSubmittedTaskImport/);
assert.match(source, /allowExistingSubmittedTaskImport =[\s\S]*slotAction\.action !== "retry_failed_before_acceptance"[\s\S]*slotAction\.action !== "retry_failed_after_acceptance"/);
assert.match(source, /persistedReplayable =[\s\S]*replayDisposition === "replayable"/);
assert.match(
  source,
  /definitiveFailedBeforeAcceptance\s*=[\s\S]*slotAction\.action === "retry_failed_before_acceptance"[\s\S]*submitTransportFailureProvesNoPaidTaskAccepted\(failedRetryReason\)[\s\S]*!definitiveFailedBeforeAcceptance[\s\S]*isUnsafePaidImageReplayReason\(failedRetryReason\)/,
  "a project-owned before-POST circuit marker must remain replayable even when its diagnostic text mentions the triggering 524"
);
assert.match(
  source,
  /persistedNonReplayable && !definitiveFailedBeforeAcceptance/,
  "legacy non_replayable metadata must not override project-owned proof that no POST occurred"
);
assert.match(
  source,
  /recordFailure === recordPaidImageFailedBeforeAcceptance[\s\S]*submitTransportFailureProvesNoPaidTaskAccepted\(message\)[\s\S]*"replayable"/,
  "new before-POST circuit failures must be persisted as replayable instead of contradictory non_replayable records"
);
assert.match(source, /!persistedReplayable[\s\S]*isUnsafePaidImageReplayReason\(failedRetryReason\)/);
assert.match(
  imageGenerationRulesSource,
  /isPaidImagePolicyCompatibilityReason\(reason: string\)[\s\S]*内容政策[\s\S]*promptChangedByVerifiedFeishuRevision[\s\S]*retry_fixed_slot_now/,
  "Chinese content-policy task failures must require a verified changed Feishu source revision"
);
assert.doesNotMatch(
  source,
  /policyCompatiblePromptText|request-" \+ paddedImageIndex \+ "-policy-retry\.json"/,
  "videos-base64 must not synthesize or persist a neutral policy fallback prompt"
);
assert.match(
  source,
  /allowFailedAfterAcceptanceDigestChange\s*=[\s\S]*isPaidImagePolicyCompatibilityReason\(failedAfterAcceptanceReason\)[\s\S]*feishuPromptRevisionVerified[\s\S]*promptDigest/,
  "Only explicit content-policy failure plus verified Feishu/本地千问 revision may authorize a digest switch"
);
assert.doesNotMatch(
  source.match(/const allowFailedAfterAcceptanceDigestChange\s*=[\s\S]*?;\n/)?.[0] || "",
  /fixedSlotRecovery\.usePolicyCompatiblePrompt/,
  "Generic provider timeouts must never authorize a request or prompt digest change"
);
assert.match(source, /submitSlots/);
assert.match(source, /roundStartImageIndex \+ missingLocalIndexes\[itemIndex\] - 1/);
assert.match(source, /sendRequest\(requestBody, "application\/json", videosBase64SubmitTimeoutMs\)/);
assert.match(source, /createConcurrencyGate\(resolveVideosBase64SubmitConcurrency\(config\.submitConcurrency\)\)/);
assert.match(source, /const videosBase64SubmitGate =[\s\S]*createConcurrencyGate\(\s*resolveVideosBase64SubmitConcurrency\(imageGenerationConfig\.submitConcurrency\)\s*\)/);
assert.match(source, /videosBase64SubmitGate,\s*videosBase64SubmitCircuit,\s*paidImageLedger:/);
assert.match(source, /if \(!options\.feishuBatchFingerprint \|\| !options\.feishuRecordId \|\| !options\.paidImageSubmissionLedgerDir\)/);
assert.doesNotMatch(
  source,
  /submitGate\.run\(\(\) => sendRequest\(requestBody, "application\/json", videosBase64SubmitTimeoutMs\)\)/,
  "videos-base64 paid submit requests must not bypass transient HTTP retry handling"
);
assert.match(source, /fetchVideosBase64TaskWithTransportRetries\(taskId, false/);
assert.match(source, /fetchVideosBase64Task\(taskId, true\)/);
assert.match(source, /downloadVideosBase64ResultWithTransportRetries\(resultUrl, targetFile/);
assert.equal(
  shouldFallbackToAuthenticatedTaskContent("Image artifact failed full decode validation"),
  true,
  "a corrupt CDN result must fall back to authenticated content for the same accepted task"
);
assert.equal(shouldFallbackToAuthenticatedTaskContent("Image download failed with HTTP 404"), true);
assert.equal(shouldFallbackToAuthenticatedTaskContent("Image download failed with HTTP 403"), false);
assert.match(source, /summarizePaidImageProductLedger/);
assert.match(source, /resolvePaidImageLedgerFailureDisposition/);
assert.match(
  source,
  /settleConcurrentWork\(\s*promptIndexes\.map\(\(promptIndex\) => processPromptRound\(promptIndex\)\)[\s\S]*summarizePaidImageProductLedger/
);
assert.match(source, /fs\.existsSync\(productDir\)[\s\S]*summarizePaidImageProductLedger/);
assert.match(imageGenerationRulesSource, /export function providerExplicitlyProvesNoPaidTaskAccepted/);
assert.equal(
  hasCanonicalProviderRuleItem(ruleDoc),
  true,
  "The active main-image contract must name the sole provider family, model, mode, and endpoint in one rule item"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(ruleDoc),
  true,
  "The active main-image contract must require persisted provider submit and status artifacts in one rule item"
);
assert.match(
  ruleDoc,
  /固定 20 个 slot.*状态驱动恢复/s,
  "The active main-image contract must define recovery through the fixed 20-slot ledger"
);
assert.match(
  ruleDoc,
  /不得扫描或导入.*历史.*账本/s,
  "The active main-image contract must reject historical ledger migration"
);
assert.match(ruleDoc, /videos-base64.*Base64.*1:1.*1024x1024/s);
assert.match(ruleDoc, /实际返回.*正方形.*2K.*4K/s);
assert.match(ruleDoc, /提交结果不明确.*不得在同一子进程里自动重新提交/s);
assert.match(ruleDoc, /paid-image-ledger.*付费资产.*续跑/s);
assert.match(ruleDoc, /项目控制器.*当前飞书批次.*续跑/s);
assert.match(ruleDoc, /异步提交当前商品任务.*统一收敛.*下载全部结果/s);
assert.match(ruleDoc, /禁止 supervisor 快速重启并重新提交/s);
assert.match(ruleDoc, /固定文件槽位.*禁止按已有文件数量推算/s);
assert.match(ruleDoc, /进入发布前.*固定 raw 槽位完整性/s);
assert.match(ruleDoc, /付费 POST 接单阶段.*single-flight.*不串行等待图片生成/s);
assert.match(ruleDoc, /服务端生成、状态轮询和结果下载继续并发/s);
assert.match(ruleDoc, /已取得.*任务 ID.*状态查询.*结果下载.*传输层瞬断.*同一任务.*退避重试/s);
assert.match(ruleDoc, /queued 0.*pending 0.*供应商队列心跳.*不代表项目业务进展/s);
assert.match(ruleDoc, /watchdog.*不得.*队列心跳.*最后真实进展/s);
assert.match(ruleDoc, /ambiguous.*reserved.*优先.*付费安全阻塞/s);
assert.match(ruleDoc, /failed_after_acceptance.*固定 slot.*允许.*重试/s);
assert.match(ruleDoc, /没有取得 task ID.*没有供应商响应摘要.*fetch failed.*no-acceptance/s);
assert.match(ruleDoc, /no-acceptance.*failed_before_acceptance.*重试同一固定 slot/s);
assert.match(ruleDoc, /failed_after_acceptance.*只补同一固定 slot/s);
const ruleDocStatements = ruleDoc.split(/\r?\n/).map((line) => line.replace(/\s+/g, ""));
const stabilityStatements = stabilityChecklist.split(/\r?\n/).map((line) => line.replace(/\s+/g, ""));
assert.equal(
  ruleDocStatements.some((line) => /3分钟.*操作层外部服务等待.*退避.*慢服务阈值.*不得.*重新提交付费任务/.test(line)),
  true,
  "The operational three-minute semantics must coexist in one bounded rule statement"
);
assert.equal(
  ruleDocStatements.some((line) => /30分钟.*已受理付费任务.*观察上限.*30分钟.*最终状态查询/.test(line)),
  true,
  "The accepted-task observation ceiling and final query must coexist in one bounded rule statement"
);
assert.equal(
  stabilityStatements.some((line) => /已受理付费任务.*观察上限.*30分钟.*30分钟.*最终状态查询/.test(line)),
  true,
  "The checklist must keep the accepted-task ceiling and final query in one bounded statement"
);
assert.match(
  ruleDoc,
  /明确终态超时.*当前子进程.*同一固定 slot.*禁止.*整批.*supervisor/s,
  "Main-image rules must require local fixed-slot recovery before escalating to the supervisor"
);
assert.match(
  ruleDoc,
  /超时熔断.*supervisor.*精确冷却/s,
  "Only a fixed-slot timeout circuit may defer terminal timeouts to the supervisor"
);
assert.match(ruleDoc, /超时熔断.*3 分钟/s, "Fixed-slot timeout circuit cooldown must be three minutes");
assert.match(
  stabilityChecklist,
  /普通外部服务.*固定为 3 分钟.*不再指数增长/s,
  "Ordinary image-service waits must stay at three minutes instead of growing exponentially"
);
assert.match(
  stabilityChecklist,
  /service_error.*3 分钟起.*最长 6 小时.*指数熔断/s,
  "Explicit provider service outages must use bounded exponential cooldown to prevent paid retry storms"
);
assert.equal(
  hasCanonicalProviderRuleItem(stabilityChecklist),
  true,
  "The stability checklist must use the sole canonical paid-image provider contract in one rule item"
);
assert.equal(
  hasProviderArtifactPersistenceRuleItem(stabilityChecklist),
  true,
  "The stability checklist must keep provider artifact persistence in one rule item"
);
assert.match(
  stabilityChecklist,
  /权限.*余额.*计费.*不得自动重提/s,
  "Unsafe paid-image failures must never authorize automatic replay"
);
assert.match(ruleDoc, /内容策略.*飞书.*主图主标题.*主图副标题.*主图卖点.*本地千问/s);
assert.match(ruleDoc, /内容策略\/安全策略.*failed_after_acceptance.*飞书源修订.*本地千问.*requestDigest.*promptDigest/s);
assert.match(ruleDoc, /普通供应商失败.*不得改变 digest/s);
assert.match(ruleDoc, /禁止.*内容策略兼容降级提示词.*新旧.*本地千问.*混用/s);

assert.equal(providerExplicitlyProvesNoPaidTaskAccepted(422, "validation failed"), true);
assert.equal(providerExplicitlyProvesNoPaidTaskAccepted(401, "unauthorized"), true);
assert.equal(providerExplicitlyProvesNoPaidTaskAccepted(429, "rate limited"), false);
assert.equal(providerExplicitlyProvesNoPaidTaskAccepted(502, "upstream error"), false);
assert.equal(
  isUnsafePaidImageReplayReason(
    "videos-base64 submit failed with HTTP 524; provider_log_no_acceptance_reconciled; retry after 180000ms"
  ),
  false,
  "The internal strict provider-log reconciliation marker must authorize supervisor-delayed replay without being reclassified as ambiguous"
);
assert.deepEqual(
  resolvePaidImageSubmitHttpRetryPolicy({
    status: 524,
    responseText: "<html><title>524: A timeout occurred</title></html>"
  }),
  {
    maxRetries: 0,
    delayMs: [],
    reason: "submit_acceptance_ambiguous"
  },
  "a paid POST that receives a gateway timeout must stop after that response because upstream acceptance is unknown"
);
assert.deepEqual(
  resolvePaidImageSubmitHttpRetryPolicy({
    status: 503,
    responseText: '{"code":"fail_to_fetch_task","message":"No available channel for model gpt-image-2"}'
  }),
  {
    maxRetries: 8,
    delayMs: [60000, 90000, 120000, 180000, 180000, 180000, 180000, 180000],
    reason: "provider_gateway_unavailable"
  },
  "an explicit no-acceptance response may retain bounded paid-submit retry behavior"
);
assert.deepEqual(
  resolveImageGenerationHttpRetryPolicy({
    status: 400,
    responseText: '{"code":"fail_to_fetch_task","message":"{\\"error\\":{\\"code\\":\\"upstream_error\\",\\"message\\":\\"400 Bad Request openresty\\"}}"}'
  }),
  {
    maxRetries: 8,
    delayMs: [60000, 90000, 120000, 180000, 180000, 180000, 180000, 180000],
    reason: "provider_upstream_failed"
  },
  "nested upstream_error submit rejections must stay inside long self-driven retry instead of terminating the child"
);
assert.deepEqual(
  resolveImageGenerationHttpRetryPolicy({
    status: 400,
    responseText: "<html><head><title>400 Bad Request</title></head><body><center>openresty</center></body></html>"
  }),
  {
    maxRetries: 8,
    delayMs: [60000, 90000, 120000, 180000, 180000, 180000, 180000, 180000],
    reason: "provider_upstream_failed"
  },
  "bare openresty 400 responses must be treated as reverse-proxy outages"
);
assert.equal(
  providerExplicitlyProvesNoPaidTaskAccepted(
    503,
    '{"code":"fail_to_fetch_task","message":"{\\"error\\":{\\"code\\":\\"model_not_found\\",\\"message\\":\\"No available channel for model gpt-image-2 under group default\\"}}","data":null}'
  ),
  true
);
assert.equal(
  providerExplicitlyProvesNoPaidTaskAccepted(
    503,
    '{"error":{"code":"model_not_found","message":"No available channel for model gpt-image-2 under group default (distributor) (request id: request-11)","type":"new_api_error"}}'
  ),
  true,
  "a direct structured model_not_found response proves that no paid task was accepted"
);
assert.equal(
  providerExplicitlyProvesNoPaidTaskAccepted(
    503,
    '{"error":{"code":"upstream_error","message":"No available channel after task task-123 was accepted"}}'
  ),
  false,
  "channel text without the exact structured model_not_found code must remain fail-closed"
);
assert.equal(submitTransportFailureProvesNoPaidTaskAccepted("fetch failed"), true);
assert.equal(submitTransportFailureProvesNoPaidTaskAccepted("image generation request exceeded hard deadline 1830000ms"), true);
assert.equal(submitTransportFailureProvesNoPaidTaskAccepted("ECONNRESET before response"), true);
assert.equal(submitTransportFailureProvesNoPaidTaskAccepted("videos-base64 task abc failed"), false);
assert.equal(submitTransportFailureProvesNoPaidTaskAccepted("paid_submit_circuit_open_before_post"), true);
{
  const circuit = createPaidImageSubmitCircuit();
  assert.equal(circuit.isOpen(), false);
  circuit.trip("HTTP 524");
  assert.equal(circuit.isOpen(), true);
  assert.equal(circuit.reason(), "HTTP 524");
  circuit.trip("later failure");
  assert.equal(circuit.reason(), "HTTP 524");
  circuit.reset();
  assert.equal(circuit.isOpen(), false);
}
assert.equal(resolveVideosBase64SubmitTimeoutMs(180000, 1800000), 180000);
assert.equal(resolveVideosBase64SubmitTimeoutMs(180000, 60000), 180000);
assert.equal(
  shouldReplaceAcceptedPaidImageAfterResultDeliveryExhausted({
    taskCompleted: true,
    resultUrlStatus: 404,
    contentStatus: 502,
    contentRetriesExhausted: true
  }),
  true
);
assert.equal(
  shouldReplaceAcceptedPaidImageAfterResultDeliveryExhausted({
    taskCompleted: true,
    contentRetriesExhausted: true,
    resultUrlArtifactInvalid: true,
    contentArtifactInvalid: true
  }),
  true,
  "a completed task with corrupt bytes from both delivery paths must authorize one fixed-slot replacement"
);
assert.deepEqual(
  resolvePaidImageFixedSlotRecovery({
    failureReason: "accepted provider task returned invalid image bytes from both result URL and authenticated content after completed status",
    audit: [],
    recordedPromptDigest: "original",
    policyCompatiblePromptDigest: "policy",
    nowMs: Date.now()
  }),
  { action: "retry_fixed_slot_now", usePolicyCompatiblePrompt: false, deferMs: 0 },
  "irretrievable completed-task bytes must replace only the same fixed slot without changing its prompt"
);
for (const unsafeCase of [
  { taskCompleted: false, resultUrlStatus: 404, contentStatus: 502, contentRetriesExhausted: true },
  { taskCompleted: true, resultUrlStatus: 200, contentStatus: 502, contentRetriesExhausted: true },
  { taskCompleted: true, resultUrlStatus: 404, contentStatus: 403, contentRetriesExhausted: true },
  { taskCompleted: true, resultUrlStatus: 404, contentStatus: 502, contentRetriesExhausted: false }
]) {
  assert.equal(
    shouldReplaceAcceptedPaidImageAfterResultDeliveryExhausted(unsafeCase),
    false,
    `result-delivery replacement must fail closed for ${JSON.stringify(unsafeCase)}`
  );
}
assert.equal(resolveOpenAiCompatibleImageMode("videos-base64", "https://relay.example/v1/videos"), "videos-base64");
assert.equal(resolveOpenAiCompatibleImageMode("videos-base64", "http://relay.example/v1/videos"), "videos-base64");
const invalidEndpointUrls = [
  "file://localhost/v1/videos",
  "file:///v1/videos",
  "ftp://relay.example/v1/videos",
  "https://user:password@relay.example/v1/videos"
];
const unexpectedlyAcceptedEndpoints = invalidEndpointUrls.filter((apiUrl) => {
  try {
    resolveOpenAiCompatibleImageMode("videos-base64", apiUrl);
    return true;
  } catch {
    return false;
  }
});
assert.deepEqual(
  unexpectedlyAcceptedEndpoints,
  [],
  "image generation endpoint must use credential-free http(s) with a nonempty hostname"
);
for (const [mode, apiUrl] of [
  [undefined, "https://relay.example/v1/videos"],
  ["edits", "https://relay.example/v1/videos"],
  ["videos-base64", "https://relay.example/v1/videos/"],
  ["videos-base64", "https://relay.example/v1/videos///"],
  ["media-generate", "https://relay.example/v1/media/generate"],
  ["generations", "https://relay.example/v1/images/generations"],
  ["videos-base64", "https://relay.example/v1/images/edits"]
]) {
  assert.throws(
    () => resolveOpenAiCompatibleImageMode(mode, apiUrl),
    /videos-base64.*\/v1\/videos/i,
    `invalid provider config must fail closed: ${mode} ${apiUrl}`
  );
}
assert.equal(resolveVideosBase64SubmitConcurrency(undefined), 1);
assert.equal(resolveVideosBase64SubmitConcurrency(1), 1);
assert.equal(resolveVideosBase64SubmitConcurrency(3), 1);
assert.equal(resolveVideosBase64SubmitConcurrency(20), 1);
assert.match(source, /paid_submit_circuit_open_before_post/);
assert.match(source, /submitCircuit\.trip/);
assert.equal(
  resolvePaidImageLedgerFailureDisposition({
    expectedSlotCount: 20,
    missing: 0,
    reserved: 0,
    submitted: 1,
    completed: 18,
    failedBeforeAcceptance: 0,
    failedAfterAcceptance: 0,
    ambiguous: 1
  }),
  "safety_block"
);
assert.equal(
  resolvePaidImageLedgerFailureDisposition({
    expectedSlotCount: 20,
    missing: 0,
    reserved: 0,
    submitted: 2,
    completed: 18,
    failedBeforeAcceptance: 0,
    failedAfterAcceptance: 0,
    ambiguous: 0
  }),
  "retryable_external_wait"
);
assert.deepEqual(resolveMissingFixedImageIndexes([2, 3, 4], 4), [1]);
assert.deepEqual(resolveMissingFixedImageIndexes([1, 3], 4), [2, 4]);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "videos-base64-resume-plan-"));
const product = initializePaidImageProductLedger({
  rootDir: path.join(tmp, "ledger"),
  batchFingerprint: "batch-a",
  recordId: "record-a",
  expectedSlotCount: 4,
  providerIdentity: "provider-a",
  sourceImageDigest: "source-a"
});
const completedImage = path.join(tmp, "completed.png");
fs.writeFileSync(completedImage, fs.readFileSync("input/fixed-main-images/辅助图02.png"));
for (const slot of [1, 2, 4]) {
  reservePaidImageSlot({
    productDir: product.productDir,
    slot,
    requestDigest: `request-${slot}`,
    promptDigest: `prompt-${slot}`,
    owner: { runId: "run-a", taskId: "image-001" }
  });
  recordPaidImageSubmitted({ productDir: product.productDir, slot, providerTaskId: `provider-task-${slot}` });
  recordPaidImageCompleted({ productDir: product.productDir, slot, sourceFile: completedImage });
}
reservePaidImageSlot({
  productDir: product.productDir,
  slot: 3,
  requestDigest: "request-3",
  promptDigest: "prompt-3",
  owner: { runId: "run-a", taskId: "image-001" }
});
recordPaidImageAmbiguous({ productDir: product.productDir, slot: 3, reason: "submit transport failed before provider task id" });
reconcileAmbiguousPaidImageNoAcceptance({
  productDir: product.productDir,
  slot: 3,
  reason: "provider dashboard has no task id and no charge for slot 3"
});
assert.deepEqual(summarizeVideosBase64PaidResumePlan(product.productDir, [1, 2, 3, 4]), {
  requestedSlots: [1, 2, 3, 4],
  submitSlots: [3],
  reuseSlots: [1, 2, 4],
  pollSlots: [],
  blockedSlots: []
});

const unsafeRestartRoot = fs.mkdtempSync(path.join(os.tmpdir(), "videos-base64-unsafe-restart-"));
const unsafeRestartLedgerRoot = path.join(unsafeRestartRoot, "ledger");
const unsafeRestartSourceImage = path.join(unsafeRestartRoot, "source.png");
const completedPng = path.join(unsafeRestartRoot, "completed.png");
const unsafeRestartConfigFile = path.join(unsafeRestartRoot, "image-generation.json");
const unsafeRestartPromptFile = path.join(unsafeRestartRoot, "prompt.docx");
const unsafeRestartShopRoot = path.join(unsafeRestartRoot, "shops");
const unsafeRestartConfig = {
  provider: "openai-compatible",
  apiUrl: "https://provider.example/v1/videos",
  apiKey: "test-only-key",
  model: "gpt-image-2",
  mode: "videos-base64",
  size: "1024x1024",
  pollIntervalMs: 1
};
const unsafeRestartPromptParagraphs = [
  "selling points",
  "地点类别：office。本地千问 prompt"
];
fs.writeFileSync(unsafeRestartSourceImage, "source-image-bytes");
fs.writeFileSync(
  completedPng,
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")
);
fs.writeFileSync(unsafeRestartConfigFile, JSON.stringify(unsafeRestartConfig));
writeSimpleWordDocument(unsafeRestartPromptFile, unsafeRestartPromptParagraphs);
for (const shop of getShopSpecs()) {
  fs.mkdirSync(path.join(unsafeRestartShopRoot, `${shop.shopCode}${shop.watermarkText}`), { recursive: true });
}
// A late invalid scene must fail before even the first paid request.
{
  const badWord = path.join(unsafeRestartRoot, "invalid-last.docx");
  writeSimpleWordDocument(badWord, ["selling points", "missing location"]);
  const before = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; throw new Error("unexpected transport"); };
    await assert.rejects(generateMainImageAssets({
      runtimeDir: path.join(unsafeRestartRoot, "late-invalid"), taskId: "plan-test",
      shopRootDir: unsafeRestartShopRoot, sourceImagePath: unsafeRestartSourceImage,
      sellingPointText: "test product", brandedGenericName: "test product",
      wordFiles: [...Array(4).fill(unsafeRestartPromptFile), badWord],
      imageGenerationProvider: "openai-compatible", imageGenerationConfigFile: unsafeRestartConfigFile,
      mainImageExpectedCount: 4, mainImageCountStrategy: "exact", promptCount: 5,
      shopCodes: getShopSpecs().map(shop => shop.shopCode), imagesPerShop: 1,
      feishuRecordId: "plan-record", feishuBatchFingerprint: "plan-batch",
      paidImageSubmissionLedgerDir: unsafeRestartLedgerRoot, simulateOnly: false
    }), /exactly one scene location concept/);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = before;
  }
}
const unsafeRestartLedger = initializePaidImageProductLedger({
  rootDir: unsafeRestartLedgerRoot,
  batchFingerprint: "unsafe-restart-batch",
  recordId: "unsafe-restart-record",
  expectedSlotCount: 1,
  providerIdentity: sha256Text(JSON.stringify({
    apiUrl: unsafeRestartConfig.apiUrl,
    credentialFingerprint: sha256Text(unsafeRestartConfig.apiKey),
    model: unsafeRestartConfig.model,
    mode: unsafeRestartConfig.mode,
    size: unsafeRestartConfig.size,
    videoMetadata: {},
    requestExtra: {}
  })),
  sourceImageDigest: sha256File(unsafeRestartSourceImage)
});
const unsafeRestartVariablePrompt = buildImageEditPromptFromWord({
  paragraphs: unsafeRestartPromptParagraphs,
  promptWordFile: unsafeRestartPromptFile
});
const unsafeRestartPromptText = buildMainImageProductionPrompt({
  basePromptText: unsafeRestartVariablePrompt,
  roundIndex: 0,
  variantIndex: 0,
  hasFixedFrame: false
});
assert.match(unsafeRestartPromptText, /已审核产品文案/);
assert.match(
  unsafeRestartPromptText,
  /强制画幅约束：最终输出必须为严格的1:1正方形画布（宽度=高度）/,
  "every paid main-image prompt must repeat the square-canvas contract even when the provider ignores metadata"
);
assert.match(
  unsafeRestartPromptText,
  /不得输出3:4、4:3、2:3、3:2或其他非正方形画幅/,
  "the prompt contract must explicitly reject portrait and landscape aspect ratios"
);
assert.throws(
  () => buildImageEditPromptFromWord({
    paragraphs: ["请生成3:4竖版主图", "本地千问 prompt"],
    promptWordFile: "copied-from-content-posting.docx"
  }),
  /non-square aspect directive/,
  "a portrait directive copied from the content-posting project must fail before paid submission"
);
const unsafeRestartRequestBody = JSON.stringify({
  model: unsafeRestartConfig.model,
  prompt: unsafeRestartPromptText,
  metadata: {
    aspect_ratio: "1:1",
    size: unsafeRestartConfig.size,
    urls: [`data:image/png;base64,${fs.readFileSync(unsafeRestartSourceImage).toString("base64")}`]
  }
});
reservePaidImageSlot({
  productDir: unsafeRestartLedger.productDir,
  slot: 1,
  requestDigest: sha256Text(unsafeRestartRequestBody),
  promptDigest: sha256Text(unsafeRestartPromptText),
  owner: { runId: "first-process", taskId: "image-001" }
});
recordPaidImageSubmitted({
  productDir: unsafeRestartLedger.productDir,
  slot: 1,
  providerTaskId: "unsafe-restart-provider-task"
});
const unsafeFailureReason = "provider task failed during image generation: insufficient balance";
recordPaidImageFailedAfterAcceptance({
  productDir: unsafeRestartLedger.productDir,
  slot: 1,
  providerTaskId: "unsafe-restart-provider-task",
  reason: unsafeFailureReason,
  providerResponse: { id: "unsafe-restart-provider-task", status: "failed", message: "insufficient balance" }
});
const unsafeSlotFile = path.join(unsafeRestartLedger.productDir, "slots", "01.json");
const legacyUnsafeSignedUrl =
  "https://legacy-unsafe-replay.example/detail?sig=legacy-replay-signature&token=legacy-replay-token";
const legacyUnsafeFailureReason = `${unsafeFailureReason}; details ${legacyUnsafeSignedUrl}`;
const legacyUnsafeSlot = JSON.parse(fs.readFileSync(unsafeSlotFile, "utf8"));
legacyUnsafeSlot.reason = legacyUnsafeFailureReason;
legacyUnsafeSlot.audit.at(-1).reason = legacyUnsafeFailureReason;
fs.writeFileSync(unsafeSlotFile, JSON.stringify(legacyUnsafeSlot, null, 2) + "\n", "utf8");
const unsafeSlotBeforeRestart = fs.readFileSync(unsafeSlotFile, "utf8");
const originalFetch = globalThis.fetch;
let unsafeRestartTransportCalls = 0;
let unsafeRestartFailure;
const unsafeRestartRuntimeDir = path.join(unsafeRestartRoot, "second-process-runtime");
globalThis.fetch = async () => {
  unsafeRestartTransportCalls += 1;
  throw new Error("unsafe restart must fail closed before submission transport");
};
try {
  await assert.rejects(
    async () => {
      try {
        return await generateMainImageAssets({
          runtimeDir: unsafeRestartRuntimeDir,
          taskId: "image-001",
          shopRootDir: unsafeRestartShopRoot,
          sourceImagePath: unsafeRestartSourceImage,
          sellingPointText: "test product",
          brandedGenericName: "test product",
          wordFiles: [unsafeRestartPromptFile],
          imageGenerationProvider: "openai-compatible",
          imageGenerationConfigFile: unsafeRestartConfigFile,
          mainImageExpectedCount: 1,
          mainImageCountStrategy: "exact",
          promptCount: 1,
          shopCodes: ["01"],
          imagesPerShop: 1,
          feishuRecordId: "unsafe-restart-record",
          feishuBatchFingerprint: "unsafe-restart-batch",
          paidImageSubmissionLedgerDir: unsafeRestartLedgerRoot,
          simulateOnly: false
        });
      } catch (error) {
        unsafeRestartFailure = error;
        throw error;
      }
    },
    /insufficient balance/i,
    "a restarted process must propagate an unsafe paid failure before reserving or submitting"
  );
} finally {
  globalThis.fetch = originalFetch;
}
const unsafeRestartFailureText = String(unsafeRestartFailure?.message || unsafeRestartFailure);
assert.match(unsafeRestartFailureText, /insufficient balance/i);
assert.doesNotMatch(
  unsafeRestartFailureText,
  /https:\/\/legacy-unsafe-replay\.example|legacy-replay-signature|legacy-replay-token/
);
assert.doesNotMatch(
  readTextTree(unsafeRestartRuntimeDir),
  /https:\/\/legacy-unsafe-replay\.example|legacy-replay-signature|legacy-replay-token/
);
assert.equal(unsafeRestartTransportCalls, 0, "unsafe paid failure replay must not call submission transport after restart");
assert.equal(
  fs.readFileSync(unsafeSlotFile, "utf8"),
  unsafeSlotBeforeRestart,
  "unsafe failed_after_acceptance evidence must remain byte-for-byte unchanged after restart"
);

async function captureProviderFailure(label, fetchImpl) {
  const runtimeDir = path.join(unsafeRestartRoot, `${label}-runtime`);
  const ledgerRoot = path.join(unsafeRestartRoot, `${label}-ledger`);
  let failure;
  globalThis.fetch = fetchImpl;
  try {
    await assert.rejects(async () => {
      try {
        return await generateMainImageAssets({
          runtimeDir,
          taskId: "image-001",
          shopRootDir: unsafeRestartShopRoot,
          sourceImagePath: unsafeRestartSourceImage,
          sellingPointText: "test product",
          brandedGenericName: "test product",
          wordFiles: [unsafeRestartPromptFile],
          imageGenerationProvider: "openai-compatible",
          imageGenerationConfigFile: unsafeRestartConfigFile,
          mainImageExpectedCount: 1,
          mainImageCountStrategy: "exact",
          promptCount: 1,
          shopCodes: ["01"],
          imagesPerShop: 1,
          feishuRecordId: `${label}-record`,
          feishuBatchFingerprint: `${label}-batch`,
          paidImageSubmissionLedgerDir: ledgerRoot,
          simulateOnly: false
        });
      } catch (error) {
        failure = error;
        throw error;
      }
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  return { failureText: String(failure?.message || failure), runtimeText: readTextTree(runtimeDir) };
}

const downloadFailure = await captureProviderFailure("download-http-secret", async (url, init) => {
  if (init?.method === "POST") {
    return new Response(JSON.stringify({ id: "download-http-secret-task" }), { status: 200 });
  }
  if (String(url).endsWith("/download-http-secret-task")) {
    return new Response(
      JSON.stringify({
        id: "download-http-secret-task",
        status: "completed",
        result_url: "https://cdn.example/result.png?signature=download-signed-secret"
      }),
      { status: 200 }
    );
  }
  if (String(url).startsWith("https://cdn.example/result.png")) {
    return new Response(
      "download denied: api key download-secret-token; signed URL https://cdn.example/private?sig=download-body-secret",
      { status: 403, statusText: "Forbidden" }
    );
  }
  throw new Error(`unexpected download failure transport: ${url}`);
});
assert.match(downloadFailure.failureText, /Image download failed.*HTTP 403.*download denied/i);
assert.doesNotMatch(downloadFailure.failureText, /download-secret-token|download-(?:signed|body)-secret/);
assert.doesNotMatch(downloadFailure.runtimeText, /download-secret-token|download-(?:signed|body)-secret/);

const contentFailure = await captureProviderFailure("content-http-secret", async (url, init) => {
  if (init?.method === "POST") {
    return new Response(JSON.stringify({ id: "content-http-secret-task" }), { status: 200 });
  }
  if (String(url).endsWith("/content-http-secret-task/content")) {
    return new Response(
      "content denied: api key content-secret-token; signed URL https://cdn.example/private?sig=content-signed-secret",
      { status: 403, statusText: "Forbidden" }
    );
  }
  if (String(url).endsWith("/content-http-secret-task")) {
    return new Response(JSON.stringify({ id: "content-http-secret-task", status: "completed" }), { status: 200 });
  }
  throw new Error(`unexpected content failure transport: ${url}`);
});
assert.match(contentFailure.failureText, /content download failed.*HTTP 403.*content denied/i);
assert.doesNotMatch(contentFailure.failureText, /content-secret-token|content-signed-secret/);
assert.doesNotMatch(contentFailure.runtimeText, /content-secret-token|content-signed-secret/);

const staleResultRoot = path.join(unsafeRestartRoot, "stale-result-url");
let staleResultSubmitCalls = 0;
let staleResultContentCalls = 0;
globalThis.fetch = async (url, init) => {
  if (init?.method === "POST") {
    staleResultSubmitCalls += 1;
    return new Response(JSON.stringify({ id: "stale-result-task" }), { status: 200 });
  }
  if (String(url).endsWith("/stale-result-task/content")) {
    staleResultContentCalls += 1;
    return new Response(fs.readFileSync(completedPng), {
      status: 200,
      headers: { "content-type": "image/png" }
    });
  }
  if (String(url).endsWith("/stale-result-task")) {
    return new Response(
      JSON.stringify({
        id: "stale-result-task",
        status: "completed",
        result_url: "https://cdn.example/stale-result.png"
      }),
      { status: 200 }
    );
  }
  if (String(url) === "https://cdn.example/stale-result.png") {
    return new Response("Error 404 Object not found", { status: 404, statusText: "Not Found" });
  }
  throw new Error(`unexpected stale result transport: ${url}`);
};
try {
  await generateMainImageAssets({
    runtimeDir: path.join(staleResultRoot, "runtime"),
    taskId: "image-001",
    shopRootDir: unsafeRestartShopRoot,
    sourceImagePath: unsafeRestartSourceImage,
    sellingPointText: "test product",
    brandedGenericName: "test product",
    wordFiles: [unsafeRestartPromptFile],
    imageGenerationProvider: "openai-compatible",
    imageGenerationConfigFile: unsafeRestartConfigFile,
    mainImageExpectedCount: 1,
    mainImageCountStrategy: "exact",
    promptCount: 1,
    shopCodes: ["01"],
    imagesPerShop: 1,
    feishuRecordId: "stale-result-record",
    feishuBatchFingerprint: "stale-result-batch",
    paidImageSubmissionLedgerDir: path.join(staleResultRoot, "ledger"),
    simulateOnly: false
  });
} finally {
  globalThis.fetch = originalFetch;
}
assert.equal(staleResultSubmitCalls, 1, "a stale result URL must not resubmit the accepted paid task");
assert.equal(staleResultContentCalls, 1, "a stale result URL must fall back to authenticated task content");

const expiredContentRoot = path.join(unsafeRestartRoot, "expired-completed-content");
const expiredContentLedger = initializePaidImageProductLedger({
  rootDir: path.join(expiredContentRoot, "ledger"),
  batchFingerprint: "expired-content-batch",
  recordId: "expired-content-record",
  expectedSlotCount: 1,
  providerIdentity: unsafeRestartLedger.providerIdentity,
  sourceImageDigest: sha256File(unsafeRestartSourceImage)
});
let expiredContentSubmitCalls = 0;
globalThis.fetch = async (url, init) => {
  if (init?.method === "POST") {
    expiredContentSubmitCalls += 1;
    return new Response(
      JSON.stringify({ id: expiredContentSubmitCalls === 1 ? "expired-content-task" : "expired-content-replacement" }),
      { status: 200 }
    );
  }
  if (String(url).endsWith("/expired-content-task/content")) {
    return new Response(JSON.stringify({ code: "object_not_found" }), { status: 404, statusText: "Not Found" });
  }
  if (String(url).endsWith("/expired-content-task")) {
    return new Response(
      JSON.stringify({
        id: "expired-content-task",
        status: "completed",
        result_url: "https://cdn.example/expired-content.png"
      }),
      { status: 200 }
    );
  }
  if (String(url) === "https://cdn.example/expired-content.png") {
    return new Response("Error 404 Object not found", { status: 404, statusText: "Not Found" });
  }
  if (String(url).endsWith("/expired-content-replacement")) {
    return new Response(
      JSON.stringify({
        id: "expired-content-replacement",
        status: "completed",
        result_url: "https://provider.example/expired-content-replacement.png"
      }),
      { status: 200 }
    );
  }
  if (String(url) === "https://provider.example/expired-content-replacement.png") {
    return new Response(fs.readFileSync(completedPng), { status: 200, headers: { "content-type": "image/png" } });
  }
  throw new Error(`unexpected expired content transport: ${url}`);
};
try {
  await generateMainImageAssets({
    runtimeDir: path.join(expiredContentRoot, "runtime"),
    taskId: "image-001",
    shopRootDir: unsafeRestartShopRoot,
    sourceImagePath: unsafeRestartSourceImage,
    sellingPointText: "test product",
    brandedGenericName: "test product",
    wordFiles: [unsafeRestartPromptFile],
    imageGenerationProvider: "openai-compatible",
    imageGenerationConfigFile: unsafeRestartConfigFile,
    mainImageExpectedCount: 1,
    mainImageCountStrategy: "exact",
    promptCount: 1,
    shopCodes: ["01"],
    imagesPerShop: 1,
    feishuRecordId: "expired-content-record",
    feishuBatchFingerprint: "expired-content-batch",
    paidImageSubmissionLedgerDir: path.join(expiredContentRoot, "ledger"),
    simulateOnly: false
  });
} finally {
  globalThis.fetch = originalFetch;
}
assert.equal(expiredContentSubmitCalls, 2, "double 404 recovery must replace only the expired fixed slot once");
const expiredContentSlot = JSON.parse(
  fs.readFileSync(path.join(expiredContentLedger.productDir, "slots", "01.json"), "utf8")
);
assert.equal(expiredContentSlot.state, "completed");
assert.equal(expiredContentSlot.providerTaskId, "expired-content-replacement");
assert.equal(
  expiredContentSlot.audit.filter((entry) => entry.state === "failed_after_acceptance").length,
  1,
  "double 404 recovery must preserve exactly one accepted-task expiration record"
);

const exhaustedGatewayRoot = path.join(unsafeRestartRoot, "completed-result-gateway-exhausted");
const exhaustedGatewayLedger = initializePaidImageProductLedger({
  rootDir: path.join(exhaustedGatewayRoot, "ledger"),
  batchFingerprint: "gateway-exhausted-batch",
  recordId: "gateway-exhausted-record",
  expectedSlotCount: 1,
  providerIdentity: unsafeRestartLedger.providerIdentity,
  sourceImageDigest: sha256File(unsafeRestartSourceImage)
});
let exhaustedGatewaySubmitCalls = 0;
let exhaustedGatewayContentCalls = 0;
const originalSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, Math.min(Number(delay) || 0, 1), ...args);
globalThis.fetch = async (url, init) => {
  if (init?.method === "POST") {
    exhaustedGatewaySubmitCalls += 1;
    return new Response(
      JSON.stringify({
        id: exhaustedGatewaySubmitCalls === 1 ? "gateway-exhausted-task" : "gateway-exhausted-replacement"
      }),
      { status: 200 }
    );
  }
  if (String(url).endsWith("/gateway-exhausted-task/content")) {
    exhaustedGatewayContentCalls += 1;
    return new Response("Bad gateway", { status: 502, statusText: "Bad Gateway" });
  }
  if (String(url).endsWith("/gateway-exhausted-task")) {
    return new Response(
      JSON.stringify({
        id: "gateway-exhausted-task",
        status: "completed",
        progress: 100,
        result_url: "https://cdn.example/gateway-exhausted.png"
      }),
      { status: 200 }
    );
  }
  if (String(url) === "https://cdn.example/gateway-exhausted.png") {
    return new Response("Error 404 Object not found", { status: 404, statusText: "Not Found" });
  }
  if (String(url).endsWith("/gateway-exhausted-replacement")) {
    return new Response(
      JSON.stringify({
        id: "gateway-exhausted-replacement",
        status: "completed",
        progress: 100,
        result_url: "https://provider.example/gateway-exhausted-replacement.png"
      }),
      { status: 200 }
    );
  }
  if (String(url) === "https://provider.example/gateway-exhausted-replacement.png") {
    return new Response(fs.readFileSync(completedPng), { status: 200, headers: { "content-type": "image/png" } });
  }
  throw new Error(`unexpected exhausted gateway transport: ${url}`);
};
try {
  await generateMainImageAssets({
    runtimeDir: path.join(exhaustedGatewayRoot, "runtime"),
    taskId: "image-001",
    shopRootDir: unsafeRestartShopRoot,
    sourceImagePath: unsafeRestartSourceImage,
    sellingPointText: "test product",
    brandedGenericName: "test product",
    wordFiles: [unsafeRestartPromptFile],
    imageGenerationProvider: "openai-compatible",
    imageGenerationConfigFile: unsafeRestartConfigFile,
    mainImageExpectedCount: 1,
    mainImageCountStrategy: "exact",
    promptCount: 1,
    shopCodes: ["01"],
    imagesPerShop: 1,
    feishuRecordId: "gateway-exhausted-record",
    feishuBatchFingerprint: "gateway-exhausted-batch",
    paidImageSubmissionLedgerDir: path.join(exhaustedGatewayRoot, "ledger"),
    simulateOnly: false
  });
} finally {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;
}
assert.equal(exhaustedGatewayContentCalls, 9, "completed-task content must exhaust the initial read plus 8 retries");
assert.equal(exhaustedGatewaySubmitCalls, 2, "exhausted result delivery must replace only the fixed lost-result slot");
const exhaustedGatewaySlot = JSON.parse(
  fs.readFileSync(path.join(exhaustedGatewayLedger.productDir, "slots", "01.json"), "utf8")
);
assert.equal(exhaustedGatewaySlot.state, "completed");
assert.equal(exhaustedGatewaySlot.providerTaskId, "gateway-exhausted-replacement");
assert.match(
  exhaustedGatewaySlot.audit.find((entry) => entry.state === "failed_after_acceptance")?.reason || "",
  /completed.*result URL.*404.*content.*502.*exhausted/i,
  "the fixed-slot ledger must preserve all evidence needed to authorize the one replacement"
);

const expiredTaskRoot = path.join(unsafeRestartRoot, "expired-accepted-task");
const expiredTaskLedger = initializePaidImageProductLedger({
  rootDir: path.join(expiredTaskRoot, "ledger"),
  batchFingerprint: "expired-task-batch",
  recordId: "expired-task-record",
  expectedSlotCount: 1,
  providerIdentity: unsafeRestartLedger.providerIdentity,
  sourceImageDigest: sha256File(unsafeRestartSourceImage)
});
reservePaidImageSlot({
  productDir: expiredTaskLedger.productDir,
  slot: 1,
  requestDigest: sha256Text(unsafeRestartRequestBody),
  promptDigest: sha256Text(unsafeRestartPromptText),
  owner: { runId: "expired-first-process", taskId: "image-001" }
});
recordPaidImageSubmitted({
  productDir: expiredTaskLedger.productDir,
  slot: 1,
  providerTaskId: "expired-provider-task"
});
let expiredTaskSubmitCalls = 0;
let expiredTaskOldPollCalls = 0;
globalThis.fetch = async (url, init) => {
  if (init?.method === "POST") {
    expiredTaskSubmitCalls += 1;
    return new Response(JSON.stringify({ id: "expired-task-replacement" }), { status: 200 });
  }
  if (String(url).endsWith("/expired-provider-task")) {
    expiredTaskOldPollCalls += 1;
    return new Response(JSON.stringify({ code: "task_not_found", message: "task expired" }), {
      status: 404,
      statusText: "Not Found"
    });
  }
  if (String(url).endsWith("/expired-task-replacement")) {
    return new Response(
      JSON.stringify({
        id: "expired-task-replacement",
        status: "completed",
        result_url: "https://provider.example/expired-task-replacement.png"
      }),
      { status: 200 }
    );
  }
  if (String(url) === "https://provider.example/expired-task-replacement.png") {
    return new Response(fs.readFileSync(completedPng), {
      status: 200,
      headers: { "content-type": "image/png" }
    });
  }
  throw new Error(`unexpected expired task transport: ${url}`);
};
try {
  await generateMainImageAssets({
    runtimeDir: path.join(expiredTaskRoot, "runtime"),
    taskId: "image-001",
    shopRootDir: unsafeRestartShopRoot,
    sourceImagePath: unsafeRestartSourceImage,
    sellingPointText: "test product",
    brandedGenericName: "test product",
    wordFiles: [unsafeRestartPromptFile],
    imageGenerationProvider: "openai-compatible",
    imageGenerationConfigFile: unsafeRestartConfigFile,
    mainImageExpectedCount: 1,
    mainImageCountStrategy: "exact",
    promptCount: 1,
    shopCodes: ["01"],
    imagesPerShop: 1,
    feishuRecordId: "expired-task-record",
    feishuBatchFingerprint: "expired-task-batch",
    paidImageSubmissionLedgerDir: path.join(expiredTaskRoot, "ledger"),
    simulateOnly: false
  });
} finally {
  globalThis.fetch = originalFetch;
}
assert.equal(expiredTaskOldPollCalls, 1, "an expired accepted task must be queried once before recovery");
assert.equal(expiredTaskSubmitCalls, 1, "recovery must replace only the expired fixed paid slot once");
const expiredTaskSlot = JSON.parse(
  fs.readFileSync(path.join(expiredTaskLedger.productDir, "slots", "01.json"), "utf8")
);
assert.equal(expiredTaskSlot.state, "completed");
assert.equal(expiredTaskSlot.providerTaskId, "expired-task-replacement");
assert.deepEqual(
  expiredTaskSlot.audit.map((entry) => entry.state),
  ["reserved", "submitted", "failed_after_acceptance", "reserved", "submitted", "completed"],
  "expired-task recovery must preserve an auditable fixed-slot transition history"
);

const malformedSubmitFailure = await captureProviderFailure("malformed-submit-secret", async (_url, init) => {
  if (init?.method === "POST") {
    return new Response(
      "authentication failed: api key malformed-submit-token https://signed.example/submit?sig=malformed-submit-signed",
      { status: 200 }
    );
  }
  throw new Error("malformed submit must fail before status transport");
});
assert.match(malformedSubmitFailure.failureText, /submit response was not JSON.*authentication failed/i);
assert.doesNotMatch(malformedSubmitFailure.failureText, /malformed-submit-token|malformed-submit-signed/);
assert.doesNotMatch(malformedSubmitFailure.runtimeText, /malformed-submit-token|malformed-submit-signed/);

const malformedStatusFailure = await captureProviderFailure("malformed-status-secret", async (url, init) => {
  if (init?.method === "POST") {
    return new Response(JSON.stringify({ id: "malformed-status-secret-task" }), { status: 200 });
  }
  if (String(url).endsWith("/malformed-status-secret-task")) {
    return new Response(
      "authentication failed: api key malformed-status-token https://signed.example/status?sig=malformed-status-signed",
      { status: 200 }
    );
  }
  throw new Error(`unexpected malformed status transport: ${url}`);
});
assert.match(malformedStatusFailure.failureText, /status response was not JSON.*authentication failed/i);
assert.doesNotMatch(malformedStatusFailure.failureText, /malformed-status-token|malformed-status-signed/);
assert.doesNotMatch(malformedStatusFailure.runtimeText, /malformed-status-token|malformed-status-signed/);

const policyRestartLedgerRoot = path.join(unsafeRestartRoot, "policy-retry-ledger");
const policyRestartLedger = initializePaidImageProductLedger({
  rootDir: policyRestartLedgerRoot,
  batchFingerprint: "policy-restart-batch",
  recordId: "policy-restart-record",
  expectedSlotCount: 2,
  providerIdentity: unsafeRestartLedger.providerIdentity,
  sourceImageDigest: sha256File(unsafeRestartSourceImage)
});
for (const slot of [1, 2]) {
  reservePaidImageSlot({
    productDir: policyRestartLedger.productDir,
    slot,
    requestDigest: sha256Text(unsafeRestartRequestBody),
    promptDigest: sha256Text(unsafeRestartPromptText),
    owner: { runId: "policy-first-process", taskId: "image-001" }
  });
  recordPaidImageSubmitted({
    productDir: policyRestartLedger.productDir,
    slot,
    providerTaskId: `policy-original-task-${slot}`
  });
}
recordPaidImageCompleted({
  productDir: policyRestartLedger.productDir,
  slot: 1,
  providerTaskId: "policy-original-task-1",
  sourceFile: completedPng
});
recordPaidImageFailedAfterAcceptance({
  productDir: policyRestartLedger.productDir,
  slot: 2,
  providerTaskId: "policy-original-task-2",
  reason: 'provider task failed: {"code":"upstream_error","message":"content policy violation"}',
  providerResponse: { id: "policy-original-task-2", status: "failed", code: "upstream_error" }
});
const completedSlotFile = path.join(policyRestartLedger.productDir, "slots", "01.json");
const completedSlotBeforeRestart = fs.readFileSync(completedSlotFile, "utf8");
let policyPreAcceptanceFailureCalls = 0;
globalThis.fetch = async (_url, init) => {
  if (init?.method === "POST") {
    policyPreAcceptanceFailureCalls += 1;
    throw new Error("fetch failed");
  }
  throw new Error("policy pre-acceptance failure must not reach status transport");
};
try {
  await assert.rejects(
    generateMainImageAssets({
      runtimeDir: path.join(unsafeRestartRoot, "policy-pre-acceptance-failure-runtime"),
      taskId: "image-001",
      shopRootDir: unsafeRestartShopRoot,
      sourceImagePath: unsafeRestartSourceImage,
      sellingPointText: "test product",
      brandedGenericName: "test product",
      wordFiles: [unsafeRestartPromptFile],
      imageGenerationProvider: "openai-compatible",
      imageGenerationConfigFile: unsafeRestartConfigFile,
      mainImageExpectedCount: 2,
      mainImageCountStrategy: "exact",
      promptCount: 1,
      shopCodes: ["01"],
      imagesPerShop: 2,
      feishuRecordId: "policy-restart-record",
      feishuBatchFingerprint: "policy-restart-batch",
      paidImageSubmissionLedgerDir: policyRestartLedgerRoot,
      simulateOnly: false
    }),
    /feishu_source_reselection_required/i
  );
} finally {
  globalThis.fetch = originalFetch;
}
assert.equal(policyPreAcceptanceFailureCalls, 0, "an unchanged policy-rejected prompt must not submit a neutral fallback");
assert.equal(
  JSON.parse(fs.readFileSync(path.join(policyRestartLedger.productDir, "slots", "02.json"), "utf8")).state,
  "failed_after_acceptance",
  "the rejected slot must remain blocked until Feishu source and本地千问are regenerated"
);
const revisedPolicyPromptFile = path.join(unsafeRestartRoot, "prompt-feishu-revision.docx");
writeSimpleWordDocument(revisedPolicyPromptFile, [
  "突出放大的有设计感的艺术字：新主标题，尺寸略小一些的有设计感的艺术字：新副标题，官方正品，新卖点一，新卖点二，新卖点三，新卖点四，新卖点五，图示产品的使用步骤，突出产品使用部位。",
  "地点类别：office。与新产品卖点绑定的新本地千问提示词，明亮电商场景，产品主体放大"
]);
let policyRestartSubmitCalls = 0;
globalThis.fetch = async (url, init) => {
  if (init?.method === "POST") {
    policyRestartSubmitCalls += 1;
    return new Response(JSON.stringify({ id: "policy-retry-task-2" }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }
  if (String(url).endsWith("/policy-retry-task-2")) {
    return new Response(JSON.stringify({
      id: "policy-retry-task-2",
      status: "completed",
      result_url: "https://provider.example/policy-retry-result.png"
    }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (String(url) === "https://provider.example/policy-retry-result.png") {
    return new Response(fs.readFileSync(completedPng), { status: 200, headers: { "content-type": "image/png" } });
  }
  throw new Error(`unexpected policy restart transport: ${url}`);
};
try {
  await generateMainImageAssets({
    runtimeDir: path.join(unsafeRestartRoot, "policy-second-process-runtime"),
    taskId: "image-001",
    shopRootDir: unsafeRestartShopRoot,
    sourceImagePath: unsafeRestartSourceImage,
    sellingPointText: "test product",
    brandedGenericName: "test product",
    wordFiles: [revisedPolicyPromptFile],
    feishuPromptRevisionVerified: true,
    imageGenerationProvider: "openai-compatible",
    imageGenerationConfigFile: unsafeRestartConfigFile,
    mainImageExpectedCount: 2,
    mainImageCountStrategy: "exact",
    promptCount: 1,
    shopCodes: ["01"],
    imagesPerShop: 2,
    feishuRecordId: "policy-restart-record",
    feishuBatchFingerprint: "policy-restart-batch",
    paidImageSubmissionLedgerDir: policyRestartLedgerRoot,
    simulateOnly: false
  });
} finally {
  globalThis.fetch = originalFetch;
}
assert.equal(policyRestartSubmitCalls, 1, "restart must resubmit exactly the failed content-policy slot");
assert.equal(
  fs.readFileSync(completedSlotFile, "utf8"),
  completedSlotBeforeRestart,
  "content-policy restart must leave an already completed slot unchanged"
);
assert.equal(
  JSON.parse(fs.readFileSync(path.join(policyRestartLedger.productDir, "slots", "02.json"), "utf8")).state,
  "completed",
  "the bounded content-policy retry must complete only its failed fixed slot"
);

for (const [reason, expectedUnsafe] of [
  ["provider task failed: content policy violation", false],
  ["provider task failed: content forbidden by policy", false],
  ["fetch failed before a provider response", false],
  ['HTTP 400: {"code":"fail_to_fetch_task"}', false],
  ["HTTP 403: access forbidden", true],
  ["provider task failed: permission denied", true],
  ["provider task failed: authentication failed", true]
]) {
  assert.equal(isUnsafePaidImageReplayReason(reason), expectedUnsafe, `paid replay safety mismatch: ${reason}`);
}
for (const safeFinancialSubstring of [
  "provider task failed: white balance adjustment failed",
  "provider task failed: unbalanced dimensions",
  "provider task failed: accreditation watermark rejected"
]) {
  assert.equal(
    isUnsafePaidImageReplayReason(safeFinancialSubstring),
    false,
    `non-financial substring must remain bounded retryable: ${safeFinancialSubstring}`
  );
}
for (const unsafeFinancialReason of [
  "provider task failed: insufficient balance",
  "provider task failed: insufficient credit",
  "provider task failed: quota exceeded",
  "provider task failed: billing account disabled",
  "provider task failed: payment required",
  "provider task failed: rate limit exceeded",
  "provider task failed: limit exceeded",
  "provider task failed: account limit exceeded",
  "provider task failed: monthly limit reached",
  "provider task failed: insufficient funds",
  "provider task failed: limit_exceeded",
  "provider task failed: insufficient_funds"
]) {
  assert.equal(
    isUnsafePaidImageReplayReason(unsafeFinancialReason),
    true,
    `explicit financial failure must be non-replayable: ${unsafeFinancialReason}`
  );
}
assert.equal(
  isUnsafePaidImageReplayPayload({
    status: "failed",
    errors: [
      ...Array.from({ length: 140 }, (_, index) => ({ message: `benign diagnostic ${index}` })),
      { code: "invalid_api_key", message: "authentication failed" }
    ]
  }),
  true,
  "evidence traversal must fail closed when the node budget is exceeded before unsafe evidence"
);
let depthBudgetPayload = { code: "invalid_api_key", message: "authentication failed" };
for (let depth = 0; depth < 12; depth += 1) {
  depthBudgetPayload = { error: depthBudgetPayload };
}
assert.equal(
  isUnsafePaidImageReplayPayload({ status: "failed", error: depthBudgetPayload }),
  true,
  "evidence traversal must fail closed when the depth budget is exceeded before unsafe evidence"
);
assert.equal(
  isUnsafePaidImageReplayPayload({
    status: "failed",
    diagnostics: { error: { code: "invalid_api_key", message: "authentication failed" } }
  }),
  true,
  "unsafe evidence nested under an unknown plain-object container must be classified"
);
assert.equal(
  isUnsafePaidImageReplayPayload({
    status: "failed",
    result: { errors: [{ code: "permission_denied", message: "permission denied" }] }
  }),
  true,
  "unsafe evidence nested under unknown object and array containers must be classified"
);
let unknownDepthBudgetPayload = { note: "benign" };
for (let depth = 0; depth < 12; depth += 1) {
  unknownDepthBudgetPayload = { wrapper: unknownDepthBudgetPayload };
}
assert.equal(
  isUnsafePaidImageReplayPayload({ diagnostics: unknownDepthBudgetPayload }),
  true,
  "unknown-container depth budget exhaustion must fail closed"
);
assert.equal(
  isUnsafePaidImageReplayPayload({ diagnostics: Array.from({ length: 140 }, () => ({ note: "benign" })) }),
  true,
  "unknown-container node budget exhaustion must fail closed"
);
let evidenceGetterReads = 0;
const getterBudgetPayload = {};
for (let index = 0; index < 200; index += 1) {
  Object.defineProperty(getterBudgetPayload, `diagnostic${index}`, {
    enumerable: true,
    get() {
      evidenceGetterReads += 1;
      return { note: `benign ${index}` };
    }
  });
}
assert.equal(isUnsafePaidImageReplayPayload(getterBudgetPayload), true);
assert.ok(
  evidenceGetterReads <= 128,
  `evidence traversal must stop reading getters at its node budget; reads=${evidenceGetterReads}`
);
assert.equal(
  isUnsafePaidImageReplayPayload({ diagnostics: { note: "small benign diagnostic" }, status: "failed" }),
  false,
  "small fully inspected unknown-container diagnostics must not become unsafe"
);
assert.equal(
  isUnsafePaidImageReplayPayload({
    status: "failed",
    diagnostics: { Error: { Code: "invalid_api_key", error_description: "authentication failed" } }
  }),
  true,
  "structured unsafe evidence keys and aliases must be matched case-insensitively"
);
assert.equal(
  isUnsafePaidImageReplayPayload({ status: 401, error_description: "provider rejected credentials" }),
  true,
  "numeric 401 status evidence must be non-replayable"
);
assert.equal(
  isUnsafePaidImageReplayPayload({ data: { Status: 403, Message: "request rejected" } }),
  true,
  "nested numeric 403 status evidence must be non-replayable"
);
for (const payload of [
  { Code: 401 },
  { diagnostics: { error_code: 403 } },
  { data: { Status_Code: 401 } }
]) {
  assert.equal(
    isUnsafePaidImageReplayPayload(payload),
    true,
    `numeric authorization code alias must be non-replayable: ${JSON.stringify(payload)}`
  );
}
for (const payload of [{ code: 200 }, { error_code: 500 }, { status_code: 429 }]) {
  assert.equal(
    isUnsafePaidImageReplayPayload(payload),
    false,
    `arbitrary numeric code evidence must remain replayable: ${JSON.stringify(payload)}`
  );
}

const unsafeBeforeLedgerRoot = path.join(unsafeRestartRoot, "unsafe-before-ledger");
const unsafeBeforeLedger = initializePaidImageProductLedger({
  rootDir: unsafeBeforeLedgerRoot,
  batchFingerprint: "unsafe-before-batch",
  recordId: "unsafe-before-record",
  expectedSlotCount: 1,
  providerIdentity: unsafeRestartLedger.providerIdentity,
  sourceImageDigest: sha256File(unsafeRestartSourceImage)
});
reservePaidImageSlot({
  productDir: unsafeBeforeLedger.productDir,
  slot: 1,
  requestDigest: sha256Text(unsafeRestartRequestBody),
  promptDigest: sha256Text(unsafeRestartPromptText),
  owner: { runId: "unsafe-before-first-process", taskId: "image-001" }
});
recordPaidImageFailedBeforeAcceptance({
  productDir: unsafeBeforeLedger.productDir,
  slot: 1,
  reason: "HTTP 401: authentication failed"
});
const unsafeBeforeSlotFile = path.join(unsafeBeforeLedger.productDir, "slots", "01.json");
const unsafeBeforeSlotBeforeRestart = fs.readFileSync(unsafeBeforeSlotFile, "utf8");
let unsafeBeforeTransportCalls = 0;
globalThis.fetch = async () => {
  unsafeBeforeTransportCalls += 1;
  throw new Error("unsafe failed-before-acceptance restart must not reach transport");
};
try {
  await assert.rejects(
    () => generateMainImageAssets({
      runtimeDir: path.join(unsafeRestartRoot, "unsafe-before-second-process-runtime"),
      taskId: "image-001",
      shopRootDir: unsafeRestartShopRoot,
      sourceImagePath: unsafeRestartSourceImage,
      sellingPointText: "test product",
      brandedGenericName: "test product",
      wordFiles: [unsafeRestartPromptFile],
      imageGenerationProvider: "openai-compatible",
      imageGenerationConfigFile: unsafeRestartConfigFile,
      mainImageExpectedCount: 1,
      mainImageCountStrategy: "exact",
      promptCount: 1,
      shopCodes: ["01"],
      imagesPerShop: 1,
      feishuRecordId: "unsafe-before-record",
      feishuBatchFingerprint: "unsafe-before-batch",
      paidImageSubmissionLedgerDir: unsafeBeforeLedgerRoot,
      simulateOnly: false
    }),
    /authentication failed/i
  );
} finally {
  globalThis.fetch = originalFetch;
}
assert.equal(unsafeBeforeTransportCalls, 0, "unsafe failed-before restart must not call submission transport");
assert.equal(
  fs.readFileSync(unsafeBeforeSlotFile, "utf8"),
  unsafeBeforeSlotBeforeRestart,
  "unsafe failed-before ledger evidence must remain byte-for-byte unchanged"
);

const submitHttpLedgerRoot = path.join(unsafeRestartRoot, "submit-http-ledger");
const submitHttpRuntimeDir = path.join(unsafeRestartRoot, "submit-http-runtime");
const submitHttpSecret = "submit-http-secret-token";
let submitHttpFailure;
globalThis.fetch = async () =>
  new Response(
    JSON.stringify({ code: "invalid_api_key", message: `authentication failed: api key ${submitHttpSecret}` }),
    { status: 401, statusText: "Unauthorized" }
  );
try {
  await assert.rejects(
    async () => {
      try {
        return await generateMainImageAssets({
          runtimeDir: submitHttpRuntimeDir,
          taskId: "image-001",
          shopRootDir: unsafeRestartShopRoot,
          sourceImagePath: unsafeRestartSourceImage,
          sellingPointText: "test product",
          brandedGenericName: "test product",
          wordFiles: [unsafeRestartPromptFile],
          imageGenerationProvider: "openai-compatible",
          imageGenerationConfigFile: unsafeRestartConfigFile,
          mainImageExpectedCount: 1,
          mainImageCountStrategy: "exact",
          promptCount: 1,
          shopCodes: ["01"],
          imagesPerShop: 1,
          feishuRecordId: "submit-http-record",
          feishuBatchFingerprint: "submit-http-batch",
          paidImageSubmissionLedgerDir: submitHttpLedgerRoot,
          simulateOnly: false
        });
      } catch (error) {
        submitHttpFailure = error;
        throw error;
      }
    },
    /HTTP 401|authentication failed/i
  );
} finally {
  globalThis.fetch = originalFetch;
}
assert.match(String(submitHttpFailure?.message || submitHttpFailure), /HTTP 401/i);
assert.doesNotMatch(String(submitHttpFailure?.message || submitHttpFailure), new RegExp(submitHttpSecret));
assert.match(readTextTree(submitHttpRuntimeDir), /invalid_api_key|authentication failed/i);
assert.doesNotMatch(readTextTree(submitHttpRuntimeDir), new RegExp(submitHttpSecret));
const submitHttpLedgerText = readTextTree(submitHttpLedgerRoot);
assert.match(submitHttpLedgerText, /non_replayable/);
assert.doesNotMatch(submitHttpLedgerText, new RegExp(submitHttpSecret));

const submitSignedUrlLedgerRoot = path.join(unsafeRestartRoot, "submit-signed-url-ledger");
const submitSignedUrlRuntimeDir = path.join(unsafeRestartRoot, "submit-signed-url-runtime");
const submitSignedUrl =
  "https://provider.example/help?sig=ledger-signed-value&token=ledger-query-value";
let submitSignedUrlCalls = 0;
globalThis.fetch = async () => {
  submitSignedUrlCalls += 1;
  return new Response(
    JSON.stringify({ code: "request_rejected", message: `details ${submitSignedUrl}` }),
    { status: 401, statusText: "Unauthorized" }
  );
};
try {
  await assert.rejects(
    () => generateMainImageAssets({
      runtimeDir: submitSignedUrlRuntimeDir,
      taskId: "image-001",
      shopRootDir: unsafeRestartShopRoot,
      sourceImagePath: unsafeRestartSourceImage,
      sellingPointText: "test product",
      brandedGenericName: "test product",
      wordFiles: [unsafeRestartPromptFile],
      imageGenerationProvider: "openai-compatible",
      imageGenerationConfigFile: unsafeRestartConfigFile,
      mainImageExpectedCount: 1,
      mainImageCountStrategy: "exact",
      promptCount: 1,
      shopCodes: ["01"],
      imagesPerShop: 1,
      feishuRecordId: "submit-signed-url-record",
      feishuBatchFingerprint: "submit-signed-url-batch",
      paidImageSubmissionLedgerDir: submitSignedUrlLedgerRoot,
      simulateOnly: false
    }),
    /HTTP 401/i
  );
} finally {
  globalThis.fetch = originalFetch;
}
assert.equal(submitSignedUrlCalls, 1, "submit HTTP rejection must stop after its single paid POST");
const submitSignedUrlLedgerText = readTextTree(submitSignedUrlLedgerRoot);
assert.match(submitSignedUrlLedgerText, /HTTP 401/, "safe HTTP status context must remain in the ledger");
assert.match(submitSignedUrlLedgerText, /non_replayable/);
assert.doesNotMatch(submitSignedUrlLedgerText, /https:\/\/provider\.example/);
assert.doesNotMatch(submitSignedUrlLedgerText, /ledger-signed-value/);
assert.doesNotMatch(submitSignedUrlLedgerText, /ledger-query-value/);

const statusHttpLedgerRoot = path.join(unsafeRestartRoot, "status-http-ledger");
const statusHttpRuntimeDir = path.join(unsafeRestartRoot, "status-http-runtime");
const statusHttpSecret = "status-http-secret-token";
let statusHttpFailure;
globalThis.fetch = async (url, init) => {
  if (init?.method === "POST") {
    return new Response(JSON.stringify({ id: "status-http-task" }), { status: 200 });
  }
  if (String(url).endsWith("/status-http-task")) {
    return new Response(
      JSON.stringify({ code: "status_query_unauthorized", message: `authentication failed: api key ${statusHttpSecret}` }),
      { status: 401, statusText: "Unauthorized" }
    );
  }
  throw new Error(`unexpected status HTTP transport: ${url}`);
};
try {
  await assert.rejects(
    async () => {
      try {
        return await generateMainImageAssets({
          runtimeDir: statusHttpRuntimeDir,
          taskId: "image-001",
          shopRootDir: unsafeRestartShopRoot,
          sourceImagePath: unsafeRestartSourceImage,
          sellingPointText: "test product",
          brandedGenericName: "test product",
          wordFiles: [unsafeRestartPromptFile],
          imageGenerationProvider: "openai-compatible",
          imageGenerationConfigFile: unsafeRestartConfigFile,
          mainImageExpectedCount: 1,
          mainImageCountStrategy: "exact",
          promptCount: 1,
          shopCodes: ["01"],
          imagesPerShop: 1,
          feishuRecordId: "status-http-record",
          feishuBatchFingerprint: "status-http-batch",
          paidImageSubmissionLedgerDir: statusHttpLedgerRoot,
          simulateOnly: false
        });
      } catch (error) {
        statusHttpFailure = error;
        throw error;
      }
    },
    /HTTP 401|authentication failed/i
  );
} finally {
  globalThis.fetch = originalFetch;
}
assert.match(String(statusHttpFailure?.message || statusHttpFailure), /HTTP 401/i);
assert.doesNotMatch(String(statusHttpFailure?.message || statusHttpFailure), new RegExp(statusHttpSecret));
assert.match(readTextTree(statusHttpRuntimeDir), /status_query_unauthorized|authentication failed/i);
assert.doesNotMatch(readTextTree(statusHttpRuntimeDir), new RegExp(statusHttpSecret));

const legacyRedactedLedgerRoot = path.join(unsafeRestartRoot, "legacy-redacted-ledger");
const legacyRedactedLedger = initializePaidImageProductLedger({
  rootDir: legacyRedactedLedgerRoot,
  batchFingerprint: "legacy-redacted-batch",
  recordId: "legacy-redacted-record",
  expectedSlotCount: 1,
  providerIdentity: unsafeRestartLedger.providerIdentity,
  sourceImageDigest: sha256File(unsafeRestartSourceImage)
});
reservePaidImageSlot({
  productDir: legacyRedactedLedger.productDir,
  slot: 1,
  requestDigest: sha256Text(unsafeRestartRequestBody),
  promptDigest: sha256Text(unsafeRestartPromptText),
  owner: { runId: "legacy-process", taskId: "image-001" }
});
recordPaidImageFailedBeforeAcceptance({
  productDir: legacyRedactedLedger.productDir,
  slot: 1,
  reason: "[redacted]"
});
const legacyRedactedSlotFile = path.join(legacyRedactedLedger.productDir, "slots", "01.json");
let legacyRedactedTransportCalls = 0;
globalThis.fetch = async (url, init) => {
  if (init?.method === "POST") {
    legacyRedactedTransportCalls += 1;
    return new Response(JSON.stringify({ id: "redacted-no-acceptance-retry-task" }), { status: 200 });
  }
  if (String(url).endsWith("/redacted-no-acceptance-retry-task")) {
    return new Response(JSON.stringify({
      id: "redacted-no-acceptance-retry-task",
      status: "completed",
      result_url: "https://provider.example/redacted-no-acceptance-result.png"
    }), { status: 200 });
  }
  if (String(url) === "https://provider.example/redacted-no-acceptance-result.png") {
    return new Response(fs.readFileSync(completedPng), { status: 200, headers: { "content-type": "image/png" } });
  }
  throw new Error(`unexpected redacted no-acceptance retry transport: ${url}`);
};
try {
  await generateMainImageAssets({
      runtimeDir: path.join(unsafeRestartRoot, "legacy-redacted-restart-runtime"),
      taskId: "image-001",
      shopRootDir: unsafeRestartShopRoot,
      sourceImagePath: unsafeRestartSourceImage,
      sellingPointText: "test product",
      brandedGenericName: "test product",
      wordFiles: [unsafeRestartPromptFile],
      imageGenerationProvider: "openai-compatible",
      imageGenerationConfigFile: unsafeRestartConfigFile,
      mainImageExpectedCount: 1,
      mainImageCountStrategy: "exact",
      promptCount: 1,
      shopCodes: ["01"],
      imagesPerShop: 1,
      feishuRecordId: "legacy-redacted-record",
      feishuBatchFingerprint: "legacy-redacted-batch",
      paidImageSubmissionLedgerDir: legacyRedactedLedgerRoot,
      simulateOnly: false
    });
} finally {
  globalThis.fetch = originalFetch;
}
assert.equal(
  legacyRedactedTransportCalls,
  1,
  "failed-before-acceptance state without a non-replayable disposition must retry exactly its fixed slot"
);
assert.equal(
  JSON.parse(fs.readFileSync(legacyRedactedSlotFile, "utf8")).state,
  "completed",
  "lossy reason redaction must not override definitive no-acceptance state"
);

const unsafeTerminalLedgerRoot = path.join(unsafeRestartRoot, "unsafe-terminal-ledger");
const unsafeTerminalLedger = initializePaidImageProductLedger({
  rootDir: unsafeTerminalLedgerRoot,
  batchFingerprint: "unsafe-terminal-batch",
  recordId: "unsafe-terminal-record",
  expectedSlotCount: 1,
  providerIdentity: unsafeRestartLedger.providerIdentity,
  sourceImageDigest: sha256File(unsafeRestartSourceImage)
});
let unsafeTerminalSubmitCalls = 0;
globalThis.fetch = async (url, init) => {
  if (init?.method === "POST") {
    unsafeTerminalSubmitCalls += 1;
    return new Response(JSON.stringify({ id: "unsafe-terminal-task" }), { status: 200 });
  }
  if (String(url).endsWith("/unsafe-terminal-task")) {
    return new Response(JSON.stringify({
      id: "unsafe-terminal-task",
      status: "failed",
      code: "insufficient_quota",
      message: "insufficient balance"
    }), { status: 200 });
  }
  throw new Error(`unexpected unsafe terminal transport: ${url}`);
};
try {
  await assert.rejects(
    () => generateMainImageAssets({
      runtimeDir: path.join(unsafeRestartRoot, "unsafe-terminal-runtime"),
      taskId: "image-001",
      shopRootDir: unsafeRestartShopRoot,
      sourceImagePath: unsafeRestartSourceImage,
      sellingPointText: "test product",
      brandedGenericName: "test product",
      wordFiles: [unsafeRestartPromptFile],
      imageGenerationProvider: "openai-compatible",
      imageGenerationConfigFile: unsafeRestartConfigFile,
      mainImageExpectedCount: 1,
      mainImageCountStrategy: "exact",
      promptCount: 1,
      shopCodes: ["01"],
      imagesPerShop: 1,
      feishuRecordId: "unsafe-terminal-record",
      feishuBatchFingerprint: "unsafe-terminal-batch",
      paidImageSubmissionLedgerDir: unsafeTerminalLedgerRoot,
      simulateOnly: false
    }),
    /insufficient.quota|insufficient balance/i
  );
} finally {
  globalThis.fetch = originalFetch;
}
const unsafeTerminalSlot = JSON.parse(
  fs.readFileSync(path.join(unsafeTerminalLedger.productDir, "slots", "01.json"), "utf8")
);
assert.equal(unsafeTerminalSubmitCalls, 1, "unsafe accepted terminal payload must stop before a second paid POST");
assert.equal(unsafeTerminalSlot.state, "failed_after_acceptance");
assert.match(unsafeTerminalSlot.reason, /insufficient.quota/i);
assert.match(unsafeTerminalSlot.reason, /insufficient balance/i);

for (const [label, failedPayload, expectedReason] of [
  [
    "top-level",
    { status: "failed", code: "invalid_api_key", message: "api key test-only-key" },
    "[redacted]"
  ],
  [
    "nested",
    {
      status: "failed",
      diagnostics: "x".repeat(3000),
      data: { error: { code: "invalid_api_key", message: "invalid api key sk-nested-secret-value" } }
    },
    "[redacted]"
  ],
  [
    "aliases",
    {
      status: "failed",
      diagnostics: { Error: { Code: "invalid_api_key", error_description: "authentication failed" } }
    },
    "provider task failed: unknown error"
  ],
  [
    "limit-code",
    { status: "failed", code: "limit_exceeded", message: "account limit exceeded" },
    'provider task failed: {"code":"limit_exceeded","message":"account limit exceeded"}'
  ],
  [
    "numeric-auth-code",
    { status: "failed", diagnostics: { Error: { error_code: 401, Message: "request rejected" } } },
    "provider task failed: unknown error"
  ]
]) {
  const recordId = `unsafe-api-key-${label}-record`;
  const batchFingerprint = `unsafe-api-key-${label}-batch`;
  const ledgerRoot = path.join(unsafeRestartRoot, `unsafe-api-key-${label}-ledger`);
  const ledger = initializePaidImageProductLedger({
    rootDir: ledgerRoot,
    batchFingerprint,
    recordId,
    expectedSlotCount: 1,
    providerIdentity: unsafeRestartLedger.providerIdentity,
    sourceImageDigest: sha256File(unsafeRestartSourceImage)
  });
  const initialRuntimeDir = path.join(unsafeRestartRoot, `unsafe-api-key-${label}-initial-runtime`);
  let initialSubmitCalls = 0;
  let initialFailure;
  globalThis.fetch = async (url, init) => {
    if (init?.method === "POST") {
      initialSubmitCalls += 1;
      if (initialSubmitCalls > 1) {
        throw new Error("invalid_api_key terminal failure must stop before a second POST");
      }
      return new Response(JSON.stringify({ id: `unsafe-api-key-${label}-task` }), { status: 200 });
    }
    if (String(url).endsWith(`/unsafe-api-key-${label}-task`)) {
      return new Response(JSON.stringify({ id: `unsafe-api-key-${label}-task`, ...failedPayload }), { status: 200 });
    }
    throw new Error(`unexpected ${label} invalid_api_key transport: ${url}`);
  };
  try {
    await assert.rejects(
      async () => {
        try {
          return await generateMainImageAssets({
            runtimeDir: initialRuntimeDir,
            taskId: "image-001",
            shopRootDir: unsafeRestartShopRoot,
            sourceImagePath: unsafeRestartSourceImage,
            sellingPointText: "test product",
            brandedGenericName: "test product",
            wordFiles: [unsafeRestartPromptFile],
            imageGenerationProvider: "openai-compatible",
            imageGenerationConfigFile: unsafeRestartConfigFile,
            mainImageExpectedCount: 1,
            mainImageCountStrategy: "exact",
            promptCount: 1,
            shopCodes: ["01"],
            imagesPerShop: 1,
            feishuRecordId: recordId,
            feishuBatchFingerprint: batchFingerprint,
            paidImageSubmissionLedgerDir: ledgerRoot,
            simulateOnly: false
          });
        } catch (error) {
          initialFailure = error;
          throw error;
        }
      },
      /invalid.api.key|unknown error|limit exceeded|not safe to replay|paid submission safety block/i
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(initialSubmitCalls, 1, `${label} invalid_api_key terminal failure must submit only once`);
  const slotFile = path.join(ledger.productDir, "slots", "01.json");
  const slotAfterInitialFailure = fs.readFileSync(slotFile, "utf8");
  const parsedSlot = JSON.parse(slotAfterInitialFailure);
  assert.equal(parsedSlot.state, "failed_after_acceptance");
  assert.equal(parsedSlot.replayDisposition, "non_replayable");
  assert.equal(parsedSlot.audit.at(-1)?.replayDisposition, "non_replayable");
  assert.equal(parsedSlot.reason, expectedReason);
  const secretTokenPattern = /test-only-key|sk-nested-secret-value/;
  assert.doesNotMatch(slotAfterInitialFailure, secretTokenPattern);
  assert.doesNotMatch(String(initialFailure?.message || initialFailure), secretTokenPattern);
  const runtimeArtifactText = fs
    .readdirSync(initialRuntimeDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
  assert.doesNotMatch(runtimeArtifactText, secretTokenPattern);

  let restartTransportCalls = 0;
  globalThis.fetch = async () => {
    restartTransportCalls += 1;
    throw new Error("persisted non-replayable disposition must stop before restart transport");
  };
  try {
    await assert.rejects(
      () => generateMainImageAssets({
        runtimeDir: path.join(unsafeRestartRoot, `unsafe-api-key-${label}-restart-runtime`),
        taskId: "image-001",
        shopRootDir: unsafeRestartShopRoot,
        sourceImagePath: unsafeRestartSourceImage,
        sellingPointText: "test product",
        brandedGenericName: "test product",
        wordFiles: [unsafeRestartPromptFile],
        imageGenerationProvider: "openai-compatible",
        imageGenerationConfigFile: unsafeRestartConfigFile,
        mainImageExpectedCount: 1,
        mainImageCountStrategy: "exact",
        promptCount: 1,
        shopCodes: ["01"],
        imagesPerShop: 1,
        feishuRecordId: recordId,
        feishuBatchFingerprint: batchFingerprint,
        paidImageSubmissionLedgerDir: ledgerRoot,
        simulateOnly: false
      }),
      /not safe to replay/i
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(restartTransportCalls, 0, `${label} invalid_api_key restart must not call transport`);
  assert.equal(fs.readFileSync(slotFile, "utf8"), slotAfterInitialFailure);
}

const providerFailedProduct = initializePaidImageProductLedger({
  rootDir: path.join(tmp, "provider-failed-ledger"),
  batchFingerprint: "batch-provider-failed",
  recordId: "record-provider-failed",
  expectedSlotCount: 4,
  providerIdentity: "provider-a",
  sourceImageDigest: "source-a"
});
for (const slot of [1, 2, 4]) {
  reservePaidImageSlot({
    productDir: providerFailedProduct.productDir,
    slot,
    requestDigest: `provider-failed-request-${slot}`,
    promptDigest: `provider-failed-prompt-${slot}`,
    owner: { runId: "run-a", taskId: "image-001" }
  });
  recordPaidImageSubmitted({
    productDir: providerFailedProduct.productDir,
    slot,
    providerTaskId: `provider-failed-task-${slot}`
  });
  recordPaidImageCompleted({ productDir: providerFailedProduct.productDir, slot, sourceFile: completedImage });
}
reservePaidImageSlot({
  productDir: providerFailedProduct.productDir,
  slot: 3,
  requestDigest: "provider-failed-request-3",
  promptDigest: "provider-failed-prompt-3",
  owner: { runId: "run-a", taskId: "image-001" }
});
recordPaidImageSubmitted({
  productDir: providerFailedProduct.productDir,
  slot: 3,
  providerTaskId: "provider-failed-task-3"
});
recordPaidImageFailedAfterAcceptance({
  productDir: providerFailedProduct.productDir,
  slot: 3,
  reason: "provider task failed: upstream failed",
  providerResponse: { id: "provider-failed-task-3", status: "failed", error: { message: "upstream failed" } }
});
assert.deepEqual(summarizeVideosBase64PaidResumePlan(providerFailedProduct.productDir, [1, 2, 3, 4]), {
  requestedSlots: [1, 2, 3, 4],
  submitSlots: [3],
  reuseSlots: [1, 2, 4],
  pollSlots: [],
  blockedSlots: []
});
const partialPolicyFailedProduct = initializePaidImageProductLedger({
  rootDir: path.join(tmp, "partial-policy-failed-ledger"),
  batchFingerprint: "batch-partial-policy-failed",
  recordId: "record-partial-policy-failed",
  expectedSlotCount: 4,
  providerIdentity: "provider-a",
  sourceImageDigest: "source-a"
});
for (const slot of [1, 3, 4]) {
  reservePaidImageSlot({
    productDir: partialPolicyFailedProduct.productDir,
    slot,
    requestDigest: `partial-policy-request-${slot}`,
    promptDigest: `partial-policy-prompt-${slot}`,
    owner: { runId: "run-a", taskId: "image-001" }
  });
  recordPaidImageSubmitted({
    productDir: partialPolicyFailedProduct.productDir,
    slot,
    providerTaskId: `partial-policy-task-${slot}`
  });
  recordPaidImageCompleted({ productDir: partialPolicyFailedProduct.productDir, slot, sourceFile: completedImage });
}
reservePaidImageSlot({
  productDir: partialPolicyFailedProduct.productDir,
  slot: 2,
  requestDigest: "partial-policy-request-2",
  promptDigest: "partial-policy-prompt-2",
  owner: { runId: "run-a", taskId: "image-001" }
});
recordPaidImageSubmitted({
  productDir: partialPolicyFailedProduct.productDir,
  slot: 2,
  providerTaskId: "partial-policy-task-2"
});
recordPaidImageFailedAfterAcceptance({
  productDir: partialPolicyFailedProduct.productDir,
  slot: 2,
  reason: 'provider task failed: {"code":"upstream_error","message":"提示词或图片中可能包含违规信息，请修改后重试"}',
  providerResponse: {
    id: "partial-policy-task-2",
    status: "failed",
    error: { code: "upstream_error", message: "提示词或图片中可能包含违规信息，请修改后重试" }
  }
});
assert.deepEqual(summarizeVideosBase64PaidResumePlan(partialPolicyFailedProduct.productDir, [1, 2, 3, 4]), {
  requestedSlots: [1, 2, 3, 4],
  submitSlots: [2],
  reuseSlots: [1, 3, 4],
  pollSlots: [],
  blockedSlots: []
});

// Only relay API downloads may receive the relay credential.
{
  const { downloadGeneratedImage } = await import("../dist/src/autolist/main-image-provider-action.js");
  const originalFetch = globalThis.fetch;
  const headers = [];
  try {
    globalThis.fetch = async (_, init) => {
      headers.push(new Headers(init.headers).get("authorization"));
      return new Response("", { status: 404 });
    };
    for (const url of ["https://cdn.example/v1/image", "https://relay.example/img?q=/v1/", "https://relay.example/v1/videos/id/content"]) {
      await assert.rejects(downloadGeneratedImage(url, "unused", "test-token", 1000, "https://relay.example/v1/videos"));
    }
    assert.deepEqual(headers, [null, null, "Bearer test-token"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
}
