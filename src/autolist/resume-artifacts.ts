import fs from "node:fs";
import path from "node:path";
import { isFullyDecodableImageFile } from "../utils/image-integrity.js";

export interface ReusableTaskArtifactSummary {
  reusableRawImageCount: number;
  reusablePaidImageTaskCount: number;
  reusableArtifactCount: number;
}

export function hasIncompleteFixedMainImageRoundFiles(options: {
  runtimeDir: string;
  taskId: string;
  expectedImagesPerRound: number;
  expectedPromptCount?: number;
}): boolean {
  const taskDir = path.join(options.runtimeDir, "tasks", options.taskId);
  if (!fs.existsSync(taskDir)) {
    return false;
  }
  const expected = Array.from({ length: options.expectedImagesPerRound }, (_, index) => index + 1);
  const rounds = options.expectedPromptCount === undefined
    ? fs.readdirSync(taskDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^main-image-\d+$/i.test(entry.name))
        .map((entry) => entry.name)
    : Array.from({ length: options.expectedPromptCount }, (_, index) =>
        `main-image-${String(index + 1).padStart(2, "0")}`
      );
  return rounds.some((round) => {
    const rawDir = path.join(taskDir, round, "openai-compatible", "raw");
    if (!fs.existsSync(rawDir)) return options.expectedPromptCount !== undefined;
    const candidateNames = fs.readdirSync(rawDir).filter((name) => /^generated-(\d+).*\.(png|jpe?g|webp)$/i.test(name));
    const indexes = new Set(
      candidateNames.flatMap((name) => {
        const match = /^generated-(\d+).*\.(png|jpe?g|webp)$/i.exec(name);
        return match && isFullyDecodableImageFile(path.join(rawDir, name)) ? [Number(match[1])] : [];
      })
    );
    return (candidateNames.length > 0 || options.expectedPromptCount !== undefined) &&
      expected.some((index) => !indexes.has(index));
  });
}

function walkFiles(rootDir: string, visit: (file: string) => void): void {
  if (!fs.existsSync(rootDir)) {
    return;
  }
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, visit);
      continue;
    }
    visit(fullPath);
  }
}

export function isReusableRawMainImageFile(file: string): boolean {
  return (
    path.basename(path.dirname(file)) === "raw" &&
    /^generated-\d+.*\.(png|jpe?g|webp)$/i.test(path.basename(file)) &&
    isFullyDecodableImageFile(file)
  );
}

export function isReusablePaidImageLedgerSlotFile(file: string): boolean {
  if (path.basename(path.dirname(file)) !== "slots" || !/^\d+\.json$/i.test(path.basename(file))) {
    return false;
  }
  try {
    const slot = JSON.parse(fs.readFileSync(file, "utf8")) as { state?: string; providerTaskId?: string };
    return (
      (slot.state === "submitted" || slot.state === "completed") &&
      typeof slot.providerTaskId === "string" &&
      slot.providerTaskId.length > 0
    );
  } catch {
    return false;
  }
}

export function summarizeReusableTaskArtifacts(options: {
  runtimeDir: string;
  taskId?: string;
}): ReusableTaskArtifactSummary {
  const taskDir = options.taskId ? path.join(options.runtimeDir, "tasks", options.taskId) : "";
  let reusableRawImageCount = 0;
  let reusablePaidImageTaskCount = 0;
  walkFiles(taskDir, (file) => {
    if (isReusableRawMainImageFile(file)) {
      reusableRawImageCount += 1;
    }
    if (isReusablePaidImageLedgerSlotFile(file)) {
      reusablePaidImageTaskCount += 1;
    }
  });
  return {
    reusableRawImageCount,
    reusablePaidImageTaskCount,
    reusableArtifactCount: Math.max(reusableRawImageCount, reusablePaidImageTaskCount)
  };
}

export function runDirHasReusableMainImageArtifacts(runDir: string): boolean {
  let found = false;
  walkFiles(path.join(runDir, "tasks"), (file) => {
    if (found) {
      return;
    }
    found = isReusableRawMainImageFile(file) || isReusablePaidImageLedgerSlotFile(file);
  });
  return found;
}

export function runHasMainImageRecoveryEvidence(runDir: string): boolean {
  const taskRoot = path.join(runDir, "tasks");
  let found = false;
  walkFiles(taskRoot, (file) => {
    if (found) return;
    const relative = path.relative(taskRoot, file).split(path.sep).join("/");
    found = /\/raw\/(?:generated-\d+|response-\d+)|\/staged\/\d+\/[^/]+\.(?:png|jpe?g|webp)$|\/slots\/\d+\.json$/iu.test(relative);
  });
  return found;
}
