// A cleaned log is no longer a source of truth. Use only an explicitly closed,
// matching controller job and a validated local batch when no live result exists.
export function resolveArchivedControllerStatus(
  job: { status: string; batchFingerprint?: string; startedAt: string; finishedAt?: string },
  progress?: Record<string, unknown>
): "completed" | "failed" | undefined {
  if (!job.batchFingerprint || job.batchFingerprint !== progress?.batchFingerprint ||
      !job.finishedAt || !(Date.parse(job.finishedAt) >= Date.parse(job.startedAt))) return undefined;
  if (job.status === "failed") return "failed";
  if (job.status === "completed" && progress.batchComplete === true && progress.pendingRecordCount === 0) {
    return "completed";
  }
  return undefined;
}

export type RefreshFailure = { at: string; summary: string };

export function refreshFailureSummary(output: string): string {
  const diagnostic = output.split(/\r?\n/).find(line => line.startsWith("飞书预检失败："));
  return diagnostic
    ? diagnostic.slice(0, 350) + " 请修正后重新发送“开始上架”。"
    : "飞书刷新失败，新批次未启动。请检查飞书连接、字段和附件后重试。";
}

export function selectRefreshFailureStatus(
  status: Record<string, unknown>,
  failure?: RefreshFailure
): Record<string, unknown> {
  if (!failure?.summary || !Number.isFinite(Date.parse(failure.at)) ||
      !["completed", "failed", "idle", "pending_products", "exited_unknown"].includes(String(status.status)) ||
      Date.parse(String(status.startedAt || "")) >= Date.parse(failure.at)) return status;
  return {
    ok: true, status: "failed", statusSource: "feishu-preflight",
    startedAt: failure.at, summary: failure.summary, feishuProgressReliable: false,
    realtimeProgress: { key: "feishu-preflight|" + failure.at, source: "status", message: failure.summary }
  };
}
