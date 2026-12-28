import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveFeishuImagePromptArtifact } from "../dist/src/autolist/feishu-image-prompt-artifact.js";
import { buildFeishuImagePrompts, FEISHU_IMAGE_PROMPT_VERSION } from "../dist/src/autolist/feishu-image-prompt-rules.js";
import { buildImageEditPromptFromWord } from "../dist/src/autolist/main-image-assets.js";
import { buildMainImageProductionPrompt } from "../dist/src/autolist/main-image-visual-direction-rules.js";
import { parseSelectedMainImageCopy } from "../dist/src/autolist/selling-point-rules.js";
import { hasIncompleteFixedMainImageRoundFiles } from "../dist/src/autolist/resume-artifacts.js";
import { readSimpleWordDocument, writeSimpleWordDocument } from "../dist/src/autolist/docx-lite.js";
import { normalizeFeishuProductRecord } from "../dist/src/feishu/product-records.js";

const scenes = Array.from({ length: 30 }, (_, i) => `${i + 1}、场景${i + 1}，室内光线, 保留标点。`);
const headlines = Array.from({ length: 20 }, (_, i) => `主标题${i + 1}`);
const subtitles = Array.from({ length: 20 }, (_, i) => `副标题${i + 1}`);
const sellingPoints = Array.from({ length: 100 }, (_, i) => `卖点${i + 1}`);
const lookup = (text) => ({ type: 1, value: [{ text, type: "text" }] });
const record = normalizeFeishuProductRecord({ recordId: "rec-feishu", fields: {
  主图场景: lookup(scenes.join("\n")),
  主图主标题: lookup(headlines.join("、")),
  主图副标题: lookup(subtitles.join("；")),
  主图卖点: lookup([...sellingPoints, "官方正品"].join("，"))
}}, { fieldMap: {} });
const seed = "00000000000000000000000000000001";
const prompts = buildFeishuImagePrompts(record, seed);
const copy = prompts.map((prompt) => parseSelectedMainImageCopy(prompt.sellingPointText));
const sceneTexts = scenes.map((scene) => scene.split("、")[1]);
const selectedScenes = prompts.map((prompt) => prompt.scenePrompt);
assert.equal(new Set(selectedScenes).size, 20);
assert.ok(selectedScenes.every((scene) => sceneTexts.includes(scene)));
assert.ok(selectedScenes.some((scene) => sceneTexts.indexOf(scene) >= 20));
assert.notDeepEqual(selectedScenes, sceneTexts.filter((scene) => selectedScenes.includes(scene)));
assert.notDeepEqual(copy.map((item) => item.headline), headlines);
assert.notDeepEqual(copy.map((item) => item.subtitle), subtitles);
assert.notDeepEqual(copy.flatMap((item) => item.sellingPoints), sellingPoints);
assert.deepEqual(buildFeishuImagePrompts(record, seed), prompts);
const next = buildFeishuImagePrompts(record, "00000000000000000000000000000002");
assert.notDeepEqual(new Set(next.map((prompt) => prompt.scenePrompt)), new Set(selectedScenes));
assert.notDeepEqual(next.map((prompt) => prompt.sellingPointText), prompts.map((prompt) => prompt.sellingPointText));
assert.equal(new Set(copy.map((item) => item.headline)).size, 20);
assert.equal(new Set(copy.map((item) => item.subtitle)).size, 20);
assert.ok(copy.every((item) => item.sellingPoints.length === 5));
assert.deepEqual(new Set(copy.flatMap((item) => item.sellingPoints)), new Set(sellingPoints));
assert.throws(() => buildFeishuImagePrompts({...record,
  mainImageSceneCandidateText: [...scenes.slice(0, 19), "20、" + scenes[0].split("、")[1]].join("\n")
}, seed), /20份不同场景/);
assert.throws(() => buildFeishuImagePrompts({...record,
  mainImageSellingPointCandidateText: [...sellingPoints.slice(0, 4), "官方正品"].join("，")
}, seed), /5条不同候选/);
const limited = buildFeishuImagePrompts({...record,
  mainImageHeadlineCandidateText: headlines[0], mainImageSubtitleCandidateText: subtitles[0],
  mainImageSellingPointCandidateText: sellingPoints.slice(0, 6).join("，")
}, seed);
const sets = limited.map((prompt) => parseSelectedMainImageCopy(prompt.sellingPointText).sellingPoints.sort().join());
assert.equal(new Set(sets.slice(0, 6)).size, 6);
assert.equal(new Set(limited.map((prompt) => prompt.scenePrompt)).size, 20);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "feishu-dynamic-image-prompts-"));
try {
  const input = { runtimeDir: tmp, taskId: "image-001", batchFingerprint: "batch-1", record, create: true };
  const artifact = resolveFeishuImagePromptArtifact(input);
  const saved = JSON.parse(fs.readFileSync(artifact.artifactFile, "utf8"));
  assert.match(saved.selectionSeed, /^[a-f0-9]{32}$/);
  const prompts = buildFeishuImagePrompts(record, saved.selectionSeed);
  const copy = prompts.map((prompt) => parseSelectedMainImageCopy(prompt.sellingPointText));
  assert.deepEqual(saved.prompts, prompts);
  const newArtifact = resolveFeishuImagePromptArtifact({ ...input, taskId: "image-002" });
  assert.notEqual(JSON.parse(fs.readFileSync(newArtifact.artifactFile, "utf8")).selectionSeed, saved.selectionSeed);
  const allRequests = artifact.wordFiles.map((promptWordFile, slot) => {
    const paragraphs = readSimpleWordDocument(promptWordFile);
    assert.deepEqual(paragraphs, [prompts[slot].sellingPointText, prompts[slot].scenePrompt]);
    const basePromptText = buildImageEditPromptFromWord({ paragraphs, promptWordFile });
    const request = buildMainImageProductionPrompt({ basePromptText, hasFixedFrame: false });
    assert.ok(request.includes(prompts[slot].scenePrompt));
    assert.ok(request.includes(`主标题：${copy[slot].headline}\n副标题：${copy[slot].subtitle}\n核心卖点：${copy[slot].sellingPoints.join("；")}`));
    assert.match(request, /强制画幅约束/);
    assert.match(request, /单张完整海报/);
    assert.doesNotMatch(request, /官方正品|地点类别|文字系统/);
    return request;
  });
  assert.equal(new Set(allRequests).size, 20);
  const recovery = { runtimeDir: tmp, taskId: input.taskId, expectedImagesPerRound: 1, expectedPromptCount: 2 };
  const addRaw = (round) => {
    const dir = path.join(tmp, "tasks", input.taskId, `main-image-0${round}`, "openai-compatible", "raw");
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync("input/fixed-main-images/辅助图02.png", path.join(dir, "generated-01.png"));
  };
  addRaw(1);
  assert.equal(hasIncompleteFixedMainImageRoundFiles(recovery), true);
  addRaw(2);
  assert.equal(hasIncompleteFixedMainImageRoundFiles(recovery), false);
  assert.deepEqual(resolveFeishuImagePromptArtifact({...input, create: false}), artifact);
  assert.deepEqual(resolveFeishuImagePromptArtifact(input), artifact);
  const legacyInput = { ...input, taskId: "image-003" };
  const legacy = resolveFeishuImagePromptArtifact(legacyInput);
  const legacyPrompts = buildFeishuImagePrompts(record, null);
  fs.writeFileSync(legacy.artifactFile, JSON.stringify({
    version: FEISHU_IMAGE_PROMPT_VERSION,
    batchFingerprint: legacyInput.batchFingerprint,
    recordId: record.recordId,
    taskId: legacyInput.taskId,
    prompts: legacyPrompts
  }));
  legacy.wordFiles.forEach((file, index) => {
    const { sellingPointText, scenePrompt } = legacyPrompts[index];
    writeSimpleWordDocument(file, [sellingPointText, scenePrompt]);
  });
  assert.deepEqual(resolveFeishuImagePromptArtifact(legacyInput).prompts, legacyPrompts);
  assert.throws(() => resolveFeishuImagePromptArtifact({...input, batchFingerprint: "batch-2", create: false}), /locked batch/);
  fs.writeFileSync(artifact.artifactFile, JSON.stringify({...saved, selectionSeed: "invalid"}));
  assert.throws(() => resolveFeishuImagePromptArtifact({...input, create: false}), /selection seed is invalid/);
  fs.writeFileSync(artifact.artifactFile, JSON.stringify(saved));
  writeSimpleWordDocument(artifact.wordFiles[0], [prompts[1].sellingPointText, prompts[1].scenePrompt]);
  assert.throws(() => resolveFeishuImagePromptArtifact({...input, create: false}), /Word prompt 1/);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("Feishu twenty-prompt rule passed");
