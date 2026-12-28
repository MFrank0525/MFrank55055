import fs from "node:fs";
import path from "node:path";
import type { FeishuProductRecord } from "../feishu/types.js";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { readSimpleWordDocument, writeSimpleWordDocument } from "./docx-lite.js";
import { buildFeishuImagePrompts, createFeishuImageSelectionSeed, FEISHU_IMAGE_PROMPT_VERSION } from "./feishu-image-prompt-rules.js";
import type { ScenePlanArtifact } from "./types.js";

export function resolveFeishuImagePromptArtifact(input: {
  runtimeDir: string;
  taskId: string;
  batchFingerprint: string;
  record: FeishuProductRecord;
  create: boolean;
}): ScenePlanArtifact {
  const taskDir = path.join(input.runtimeDir, "tasks", input.taskId);
  const wordDir = path.join(taskDir, "poster-word-files");
  const artifactFile = path.join(taskDir, "feishu-image-prompts.json");
  const create = input.create && !fs.existsSync(artifactFile);
  const saved = create ? undefined : JSON.parse(fs.readFileSync(artifactFile, "utf8"));
  const selectionSeed: unknown = create ? createFeishuImageSelectionSeed() : saved?.selectionSeed;
  if (selectionSeed !== undefined && (typeof selectionSeed !== "string" || !/^[a-f0-9]{32}$/u.test(selectionSeed))) {
    throw new Error("Saved Feishu main-image prompt selection seed is invalid.");
  }
  const prompts = buildFeishuImagePrompts(input.record, selectionSeed ?? null);
  const document = {
    version: FEISHU_IMAGE_PROMPT_VERSION,
    batchFingerprint: input.batchFingerprint,
    recordId: input.record.recordId,
    taskId: input.taskId,
    ...(selectionSeed === undefined ? {} : { selectionSeed }),
    prompts
  };
  const wordFiles = prompts.map((_, index) =>
    path.join(wordDir, `主图提示词${String(index + 1).padStart(2, "0")}.docx`)
  );
  if (create) {
    fs.mkdirSync(wordDir, { recursive: true });
    for (const [index, prompt] of prompts.entries()) {
      writeSimpleWordDocument(wordFiles[index], [prompt.sellingPointText, prompt.scenePrompt]);
    }
    atomicWriteJson(artifactFile, document);
  } else if (JSON.stringify(saved) !== JSON.stringify(document)) {
    throw new Error("Saved Feishu main-image prompts do not match the locked batch, product, task, or prompt text.");
  }
  for (const [index, prompt] of prompts.entries()) {
    const paragraphs = readSimpleWordDocument(wordFiles[index]);
    if (paragraphs.length !== 2 || paragraphs[0] !== prompt.sellingPointText || paragraphs[1] !== prompt.scenePrompt) {
      throw new Error(`Feishu main-image Word prompt ${index + 1} differs from the locked copy and scene.`);
    }
  }
  return { artifactFile, prompts, wordFiles };
}
