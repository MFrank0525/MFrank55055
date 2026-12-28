import fs from "node:fs";
import path from "node:path";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { paidImageProductLedgerDir, readPaidImageSlotRecord, sha256File } from "./paid-image-submission-ledger.js";
import type { MainImageArtifact, MainImageGeneratedFile } from "./types.js";

interface ImageIntegrityIdentity {
  taskDir: string;
  taskId: string;
  batchFingerprint: string;
  recordId: string;
  ledgerRoot: string;
}

function currentImageIntegrity(identity: ImageIntegrityIdentity, image: MainImageGeneratedFile) {
  const slot = image.promptIndex;
  const productDir = paidImageProductLedgerDir(identity.ledgerRoot, identity.batchFingerprint, identity.recordId);
  const paid = readPaidImageSlotRecord({ productDir, slot });
  if (paid?.state !== "completed" || !paid.resultFile || !paid.resultDigest ||
      !fs.existsSync(paid.resultFile) || sha256File(paid.resultFile) !== paid.resultDigest ||
      !image.rawImageFile || !fs.existsSync(image.rawImageFile) || !fs.existsSync(image.imageFile)) {
    throw new Error(`Main image slot ${slot} lacks a verified paid result and publish file.`);
  }
  return {
    slot,
    shopFolder: path.basename(path.dirname(image.productFolder)),
    folder: path.basename(image.productFolder),
    promptDigest: paid.promptDigest,
    paidResultDigest: paid.resultDigest,
    rawDigest: sha256File(image.rawImageFile),
    publishDigest: sha256File(image.imageFile)
  };
}

function evidenceFile(identity: ImageIntegrityIdentity): string {
  return path.join(identity.taskDir, "paid-main-image-integrity.json");
}

export function savePaidMainImageIntegrity(identity: ImageIntegrityIdentity, artifact: MainImageArtifact): void {
  atomicWriteJson(evidenceFile(identity), {
    batchFingerprint: identity.batchFingerprint,
    recordId: identity.recordId,
    taskId: identity.taskId,
    images: artifact.generatedFiles.map((image) => currentImageIntegrity(identity, image))
  });
}

export function assertPaidMainImageIntegrity(identity: ImageIntegrityIdentity, artifact: MainImageArtifact) {
  const file = evidenceFile(identity);
  if (!fs.existsSync(file)) throw new Error("Missing verified main-image evidence. Restore the original paid slots before publishing.");
  const saved = JSON.parse(fs.readFileSync(file, "utf8")) as {
    batchFingerprint?: string; recordId?: string; taskId?: string;
    images?: Array<ReturnType<typeof currentImageIntegrity>>;
  };
  const images = saved.images;
  if (saved.batchFingerprint !== identity.batchFingerprint || saved.recordId !== identity.recordId ||
      saved.taskId !== identity.taskId || !Array.isArray(images)) {
    throw new Error("Paid main-image evidence does not match the current batch, product and task.");
  }
  return new Map(artifact.generatedFiles.map((image) => {
    const actual = currentImageIntegrity(identity, image);
    const expected = images.filter((entry) => entry.slot === actual.slot);
    if (expected.length !== 1 || JSON.stringify(expected[0]) !== JSON.stringify(actual)) {
      throw new Error(`Main image slot ${actual.slot} differs from the verified paid publish file.`);
    }
    return [path.resolve(image.productFolder), { mainImageFile: image.imageFile, mainImageDigest: actual.publishDigest }];
  }));
}
