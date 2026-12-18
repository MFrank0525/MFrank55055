import { imageServiceWaitCeilingMs } from "./image-generation-rules.js";
import { sha256Text, type PaidImageSlotRecord } from "./paid-image-submission-ledger.js";

export function selectSinglePaidOwner(slots: PaidImageSlotRecord[]) {
  const { runId, taskId } = slots[0]?.owner || {};
  if (!runId || !taskId || ![runId, taskId].every(value => /^[A-Za-z0-9_-]+$/.test(value))) return undefined;
  if (!slots.every(s => s.owner?.runId === runId && s.owner?.taskId === taskId)) return undefined;
  return { runId, taskId };
}

// Only recognize this exact terminal result. Extra fields can carry a different
// failure class, such as a permission, billing or content-policy rejection.
function isGenericTaskFailure(reason = "", message = "Task failed"): boolean {
  const prefix = "provider task failed: ";
  if (!reason.startsWith(prefix)) return false;
  try {
    const value = JSON.parse(reason.slice(prefix.length));
    const matches = (item: Record<string, unknown>) =>
      item?.code === "video_generation_failed" && item.message === message;
    return matches(value) && Object.keys(value).every(key => ["code","message","error"].includes(key)) &&
      (value.error === undefined || (matches(value.error) && Object.keys(value.error).length === 2));
  } catch {
    return false;
  }
}

function isGenerationFailure(reason?: string) {
  return isGenericTaskFailure(reason) ||
    isGenericTaskFailure(reason, "没有按照预期生成图片，请重新调整提示词后重试") ||
    isGenericTaskFailure(reason, "upstream succeeded without a result url");
}

function isKnownFailedSlot(record: PaidImageSlotRecord): boolean {
  return record.state === "failed_after_acceptance" && Boolean(record.providerTaskId) &&
    record.replayDisposition !== "non_replayable" && isGenerationFailure(record.reason);
}

export function assertOriginalFailedPrompts(slots: PaidImageSlotRecord[], prompts: string[]) {
  for (const record of slots) {
    if (!isKnownFailedSlot(record)) continue;
    const prompt = prompts[record.slot - 1];
    if (!prompt || record.promptDigest !== sha256Text(prompt)) {
      throw new Error("paid image slot identity conflict before writing prompts for slot " + record.slot);
    }
  }
}

export function planFailedImageProbe(slots: PaidImageSlotRecord[], nowMs: number) {
  const pending = slots.filter(s => s.state !== "completed");
  const knownFailures = pending.filter(isKnownFailedSlot);
  const failed = knownFailures.filter(s => isGenericTaskFailure(s.reason));
  let latestMs = 0;
  let longestStreak = 0;
  for (const slot of knownFailures) {
    let count = 0;
    for (const entry of [...slot.audit].reverse()) {
      if (entry.state === "reserved" || entry.state === "submitted") continue;
      if (entry.state !== "failed_after_acceptance" || !isGenerationFailure(entry.reason)) break;
      count++;
    }
    if (count >= 6) throw new Error("paid image retry limit reached for slot " + slot.slot + ". Preserve evidence for review.");
    longestStreak = Math.max(longestStreak, count);
    latestMs = Math.max(latestMs, Date.parse(slot.updatedAt));
  }
  const threshold = Math.max(3, Math.ceil(slots.length / 2));
  const polling = pending.filter(s => s.state === "submitted" && s.providerTaskId &&
    s.audit.at(-1)?.state === "submitted" && s.audit.some(e => e.state === "failed_after_acceptance" && isGenericTaskFailure(e.reason)));
  if (polling.length === 1 && knownFailures.length + 1 === pending.length && failed.length + 1 >= threshold) {
    return {slot: polling[0].slot, deferMs: 0};
  }
  if (knownFailures.length !== pending.length || failed.length < threshold) return undefined;
  if (!Number.isFinite(latestMs) || !longestStreak) throw new Error("paid image failure history incomplete");
  const cooldownMs = Math.min(6 * 60 * 60 * 1000, imageServiceWaitCeilingMs * 2 ** (longestStreak - 1));
  return { slot: failed[0].slot, deferMs: Math.max(0, latestMs + cooldownMs - nowMs) };
}
