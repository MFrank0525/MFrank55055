import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveFeishuImagePromptArtifact } from "../dist/src/autolist/feishu-image-prompt-artifact.js";
import { buildFeishuImagePrompts } from "../dist/src/autolist/feishu-image-prompt-rules.js";
import { buildImageEditPromptFromWord } from "../dist/src/autolist/main-image-assets.js";
import { buildMainImageProductionPrompt } from "../dist/src/autolist/main-image-visual-direction-rules.js";
import { parseSelectedMainImageCopy } from "../dist/src/autolist/selling-point-rules.js";
import { hasIncompleteFixedMainImageRoundFiles } from "../dist/src/autolist/resume-artifacts.js";
import { readSimpleWordDocument, writeSimpleWordDocument } from "../dist/src/autolist/docx-lite.js";
import { normalizeFeishuProductRecord } from "../dist/src/feishu/product-records.js";

const scenes = Array.from({ length: 21 }, (_, i) => `${i + 1}、场景${i + 1}，室内光线, 保留标点。`);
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
const prompts = buildFeishuImagePrompts(record);
const copy = prompts.map((prompt) => parseSelectedMainImageCopy(prompt.sellingPointText));
assert.deepEqual(prompts.map((prompt) => prompt.scenePrompt), scenes.slice(0, 20).map((scene) => scene.split("、")[1]));
assert.equal(new Set(copy.map((item) => item.headline)).size, 20);
assert.equal(new Set(copy.map((item) => item.subtitle)).size, 20);
assert.ok(copy.every((item) => item.sellingPoints.length === 5));
assert.deepEqual(new Set(copy.flatMap((item) => item.sellingPoints)), new Set(sellingPoints));
assert.throws(() => buildFeishuImagePrompts({...record,
  mainImageSceneCandidateText: [...scenes.slice(0, 19), "20、" + scenes[0].split("、")[1]].join("\n")
}), /20份不同场景/);
assert.throws(() => buildFeishuImagePrompts({...record,
  mainImageSellingPointCandidateText: [...sellingPoints.slice(0, 4), "官方正品"].join("，")
}), /5条不同候选/);
const limited = buildFeishuImagePrompts({...record,
  mainImageHeadlineCandidateText: headlines[0], mainImageSubtitleCandidateText: subtitles[0],
  mainImageSellingPointCandidateText: sellingPoints.slice(0, 6).join("，")
});
const sets = limited.map((prompt) => parseSelectedMainImageCopy(prompt.sellingPointText).sellingPoints.sort().join());
assert.equal(new Set(sets.slice(0, 6)).size, 6);
assert.equal(new Set(limited.map((prompt) => prompt.scenePrompt)).size, 20);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "feishu-dynamic-image-prompts-"));
try {
  const input = { runtimeDir: tmp, taskId: "image-001", batchFingerprint: "batch-1", record, create: true };
  const artifact = resolveFeishuImagePromptArtifact(input);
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
  assert.throws(() => resolveFeishuImagePromptArtifact({...input, batchFingerprint: "batch-2", create: false}), /locked batch/);
  writeSimpleWordDocument(artifact.wordFiles[0], [prompts[1].sellingPointText, prompts[1].scenePrompt]);
  assert.throws(() => resolveFeishuImagePromptArtifact({...input, create: false}), /Word prompt 1/);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("Feishu twenty-prompt rule passed");
