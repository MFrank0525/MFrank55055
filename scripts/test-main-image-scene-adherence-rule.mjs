import assert from "node:assert/strict";
import { scorePoster, weights } from "../dist/src/autolist/poster-score-rules.js";
import { COPY_REVIEW_MODEL } from "../dist/src/autolist/local-vision-ollama-contract.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { inspectMainImageSceneAdherence } from "../dist/src/autolist/main-image-scene-adherence-action.js";
import { comparePosterCopy } from "../dist/src/autolist/main-image-scene-adherence-rules.js";
import {
  assertMainImageSceneAdherenceReport,
  isMainImageSceneAdherenceAccepted,
  LOCAL_QWEN_VISION_MODEL,
  MAIN_IMAGE_SCENE_ADHERENCE_GATE_VERSION,
  validateMainImageSceneAdherencePayload
} from "../dist/src/autolist/main-image-scene-adherence-rules.js";
import { requireLocalOllamaHost } from "../dist/src/autolist/local-ollama-rules.js";
import {
  assertLocalVisionModelContract,
  parseLocalVisionStructuredResponse
} from "../dist/src/autolist/local-vision-ollama-contract.js";
import { assertLocalVisionRuntimeMigrationEligible } from "../dist/src/autolist/local-vision-runtime-migration-rules.js";

assert.equal(LOCAL_QWEN_VISION_MODEL, "qwen3-vl:8b-instruct");
assert.doesNotThrow(() => assertLocalVisionModelContract({
  renderer: "qwen3-vl-instruct",
  parser: "qwen3-vl-instruct",
  capabilities: ["completion", "vision"]
}));
assert.throws(() => assertLocalVisionModelContract({
  renderer: "qwen3-vl-thinking",
  parser: "qwen3-vl-thinking",
  capabilities: ["completion", "vision", "thinking"]
}), /thinking variant rejected/);
assert.deepEqual(parseLocalVisionStructuredResponse(JSON.stringify({
  model: LOCAL_QWEN_VISION_MODEL,
  done: true,
  done_reason: "stop",
  message: { role: "assistant", content: '{"ok":true}' }
})), { model: LOCAL_QWEN_VISION_MODEL, payload: { ok: true } });
assert.throws(() => parseLocalVisionStructuredResponse(JSON.stringify({
  model: LOCAL_QWEN_VISION_MODEL,
  done: true,
  done_reason: "length",
  message: { role: "assistant", content: "", thinking: "reasoning only" }
})), /thinking-only response rejected.*done_reason=length/);
const migrationInput = {
  currentBatchFingerprint: "batch-current",
  runtimeBatchFingerprint: "batch-current",
  currentBusinessRuleFingerprint: "rules-v6",
  runtimeBusinessRuleFingerprint: "rules-v5",
  taskStatus: "failed",
  failedStep: "main_images_generated",
  failureMessage: "Local vision scene audit returned no response content.",
  generatedImageCount: 20,
  paidCompletedCount: 20,
  paidUnsafeCount: 0,
  publishManifestEntryCount: 0
};
assert.doesNotThrow(() => assertLocalVisionRuntimeMigrationEligible(migrationInput));
assert.throws(() => assertLocalVisionRuntimeMigrationEligible({ ...migrationInput, generatedImageCount: 19 }), /exactly 20 generated images/);
assert.throws(() => assertLocalVisionRuntimeMigrationEligible({ ...migrationInput, publishManifestEntryCount: 1 }), /must not have publish entries/);
assert.throws(() => assertLocalVisionRuntimeMigrationEligible({ ...migrationInput, failureMessage: "some other failure" }), /legacy empty-response failure/);

assert.equal(requireLocalOllamaHost(), "http://127.0.0.1:11434");
assert.equal(requireLocalOllamaHost("http://localhost:11434/"), "http://localhost:11434");
assert.throws(() => requireLocalOllamaHost("https://example.com"), /external model host rejected/);
assert.throws(() => requireLocalOllamaHost("http://192.168.1.8:11434"), /external model host rejected/);

const approved = { headline:"专属标题", subtitle:"日常润护", sellingPoints:["0.9%","保湿","便携","一支","清爽"] };
assert.deepEqual(comparePosterCopy(approved,{...approved,headline:"专属 标题",sellingPoints:[...approved.sellingPoints].reverse()}),[]);
for (const points of [approved.sellingPoints.slice(1),[...approved.sellingPoints,"一支"],["9%",...approved.sellingPoints.slice(1)]])
  assert.ok(comparePosterCopy(approved,{...approved,sellingPoints:points}).length);
const acceptedPayload = validateMainImageSceneAdherencePayload({
  needMatch: true,
  environmentMatch: true,
  interactionMatch: true,
  observedCopy: approved,
  art: {naturalLight:true,materialDetail:true,restrainedDesign:true,readableType:true},
  observedInteraction: "activity_trace",
  productMatchesReference: true,
  productVisible: true,
  productDominant: true,
  brandFrameClear: true,
  brandFrameBreathingRoom: true,
  observedLocationConcept: "sports",
  observedScene: "户外运动防晒场景",
  reasons: ["需求和环境清楚，人物动作可以简化。"]
}, approved, "互动关系：球拍旁有打过的球。");
assert.equal(validateMainImageSceneAdherencePayload(acceptedPayload,approved,"互动关系：人物站在沙滩上。").interactionMatch,false);
assert.equal(validateMainImageSceneAdherencePayload({...acceptedPayload,observedInteraction:"none"},approved,"互动关系：球拍旁有打过的球。").interactionMatch,false);
assert.equal(validateMainImageSceneAdherencePayload({...acceptedPayload,observedInteraction:"human_action"},approved,"互动关系：人物伸手压低帽檐。").interactionMatch,true);
const acceptedItem = {
  imageIndex: 1,
  imageFile: "/tmp/image.png",
  scenePrompt: "环境：阳光充足的户外网球场。互动关系：商品放在运动装备旁。",
  model: LOCAL_QWEN_VISION_MODEL,
  ...acceptedPayload
};
assert.doesNotThrow(() => assertMainImageSceneAdherenceReport({
  ok: true,
  gateVersion: MAIN_IMAGE_SCENE_ADHERENCE_GATE_VERSION,
  model: LOCAL_QWEN_VISION_MODEL,
  items: [acceptedItem]
}));
assert.equal(isMainImageSceneAdherenceAccepted(acceptedItem), true);
assert.equal(isMainImageSceneAdherenceAccepted({ ...acceptedItem, productVisible: true, productDominant: false }), false);
assert.equal(isMainImageSceneAdherenceAccepted({ ...acceptedItem, observedLocationConcept: "beach" }), false);
assert.equal(isMainImageSceneAdherenceAccepted({ ...acceptedItem, brandFrameBreathingRoom: false }), false);
assert.throws(() => assertMainImageSceneAdherenceReport({
  ok: false,
  gateVersion: MAIN_IMAGE_SCENE_ADHERENCE_GATE_VERSION,
  model: LOCAL_QWEN_VISION_MODEL,
  items: [{ ...acceptedItem, needMatch: false }]
}), /main_image_scene_adherence_rejected/);
assert.throws(() => assertMainImageSceneAdherenceReport({
  ok: true,
  gateVersion: MAIN_IMAGE_SCENE_ADHERENCE_GATE_VERSION,
  model: LOCAL_QWEN_VISION_MODEL,
  items: [{ ...acceptedItem, observedLocationConcept: "beach" }]
}), /observed location beach does not match target sports/);
assert.throws(() => assertMainImageSceneAdherenceReport({
  ok: true,
  gateVersion: MAIN_IMAGE_SCENE_ADHERENCE_GATE_VERSION,
  model: LOCAL_QWEN_VISION_MODEL,
  items: [
    { ...acceptedItem, imageIndex: 1, scenePrompt: "环境：阳光明亮的海边沙滩。", observedLocationConcept: "beach" },
    { ...acceptedItem, imageIndex: 2, scenePrompt: "环境：夏日海滩。", observedLocationConcept: "beach" }
  ]
}), /target scenes repeat beach/);
assert.throws(() => validateMainImageSceneAdherencePayload({
  needMatch: true,
  environmentMatch: true,
  interactionMatch: true,
  productVisible: true,
  productDominant: true,
  brandFrameClear: true,
  brandFrameBreathingRoom: true,
  observedLocationConcept: "outdoor",
  observedScene: "泛化户外空间",
  reasons: ["地点不具体。"]
}), /observedLocationConcept/);
assert.throws(() => validateMainImageSceneAdherencePayload({
  needMatch: true,
  environmentMatch: true,
  interactionMatch: true,
  productVisible: true,
  productDominant: true,
  brandFrameClear: true,
  observedLocationConcept: "sports",
  observedScene: "网球场",
  reasons: ["品牌框下方标题过近。"]
}), /brandFrameBreathingRoom/);

for (const change of [{interactionMatch:false},{productMatchesReference:false},{copyIssues:["漏卖点"]}])
  assert.equal(isMainImageSceneAdherenceAccepted({...acceptedItem,...change}),false);
assert.deepEqual(scorePoster(acceptedItem,true).components,weights);
assert.equal(scorePoster(acceptedItem,true).total,100);
assert.equal(scorePoster(acceptedItem,null).total,null);
assert.equal(scorePoster(acceptedItem,false).eligible,false);
assert.equal(scorePoster({...acceptedItem,copyIssues:["副标题"]},true).eligible,false);
assert.equal(scorePoster({...acceptedItem,art:{...acceptedItem.art,materialDetail:false,naturalLight:false}},true).eligible,false);
assert.equal(scorePoster({...acceptedItem,productDominant:false},true).total,80);
assert.throws(()=>scorePoster({...acceptedItem,art:{}},true),/Missing poster/);
const temp = fs.mkdtempSync(path.join(os.tmpdir(),"local-vision-poster-"));
const originalFetch = globalThis.fetch;
try {
  const sourceImagePath = path.join(temp,"reference");
  const imageFile = path.join(temp,"poster");
  const reportFile = path.join(temp,"report.json");
  fs.writeFileSync(sourceImagePath,"ref");
  fs.writeFileSync(imageFile,"poster");
  let chats=0;
  globalThis.fetch=async(url,init)=>{
    if(url.endsWith("/api/show")) return Response.json({renderer:"qwen3-vl-instruct",parser:"qwen3-vl-instruct",capabilities:["completion","vision"]});
    const [message]=JSON.parse(init.body).messages;
    assert.deepEqual(message.images.map(x=>Buffer.from(x,"base64").toString()),["ref","poster"]);
    assert.ok(!message.content.includes(approved.headline));
    if(++chats===1) return new Response("unavailable",{status:503});
    return Response.json({model:LOCAL_QWEN_VISION_MODEL,done:true,done_reason:"stop",
      message:{content:JSON.stringify({...acceptedPayload,brandFrameClear:false})}});
  };
  const options={sourceImagePath,approved,learningRoot:temp,reportFile,concurrency:1,
    images:[1,2].map(imageIndex=>({imageIndex,imageFile,scenePrompt:acceptedItem.scenePrompt}))};
  const result=await inspectMainImageSceneAdherence(options);
  assert.equal(result.ok,false);
  assert.deepEqual(result.failures.map(f=>f.imageIndex),[1]);
  assert.equal(result.items[0].imageIndex,2);
  assert.equal(isMainImageSceneAdherenceAccepted(result.items[0]),true);
  assert.deepEqual(JSON.parse(fs.readFileSync(reportFile)),result);
  let reviews=0;
  globalThis.fetch=async(url,init)=>{
    const {model,messages,think}=JSON.parse(init.body);
    const reviewer=model===COPY_REVIEW_MODEL;
    const renderer=reviewer?"qwen3.5":"qwen3-vl-instruct";
    if(url.endsWith("/api/show"))return Response.json({renderer,parser:renderer,capabilities:["completion","vision"]});
    assert.ok(!messages[0].content.includes(approved.headline));
    if(reviewer){reviews++;assert.equal(think,false);}
    const payload=reviewer ? {...acceptedPayload,productMatchesReference:reviews===1} :
      {...acceptedPayload,observedCopy:{...approved,headline:"未核实"},productDominant:false};
    return Response.json({model,done:true,done_reason:"stop",message:{content:JSON.stringify(payload)}});
  };
  const checked=await inspectMainImageSceneAdherence(options);
  assert.equal(reviews,2);
  assert.equal(checked.items[0].copyReview.accepted,true);
  assert.equal(checked.items[0].copyReview.original.headline,"未核实");
  assert.equal(checked.items[0].copyIssues.length,0);
  assert.equal(isMainImageSceneAdherenceAccepted(checked.items[0]),false);
  assert.equal(checked.items[1].copyReview.accepted,false);
  assert.ok(checked.items[1].copyIssues.length);
  globalThis.fetch=async()=>new Response("offline",{status:503});
  const offline=await inspectMainImageSceneAdherence(options);
  assert.equal(offline.failures.length,2);
  assert.equal(JSON.parse(fs.readFileSync(reportFile)).items.length,0);
} finally {
  globalThis.fetch=originalFetch;
  fs.rmSync(temp,{recursive:true,force:true});
}

const sceneActionSource = fs.readFileSync("src/autolist/main-image-scene-adherence-action.ts", "utf8");
assert.match(sceneActionSource, /brandFrameBreathingRoom/);
assert.match(sceneActionSource, /纵向0%–13%/);
assert.match(sceneActionSource, /纵向14%以下开始/);
assert.match(sceneActionSource, /prepareMainImageFrameBreathingAudit/);
assert.match(sceneActionSource, /inspectBreathingRoom/);
assert.match(sceneActionSource, /只检查灰色区域以外的内容/);
assert.match(sceneActionSource, /images:\s*\[fs\.readFileSync\(options\.breathingAuditFile\)/);
assert.match(sceneActionSource, /brandFrameBreathingRoom: breathingResult\.brandFrameBreathingRoom/);
assert.match(sceneActionSource, /assertLocalVisionModelAvailable/);
assert.match(sceneActionSource, /requestLocalVisionStructuredJson/);
assert.doesNotMatch(sceneActionSource, /think:\s*false/);
assert.doesNotMatch(sceneActionSource, /fetch\(`\$\{options\.host\}\/api\/chat`/);

const assetsSource = fs.readFileSync("src/autolist/main-image-assets.ts", "utf8");
assert.match(assetsSource, /await inspectMainImageSceneAdherence/);
assert.ok(
  assetsSource.lastIndexOf("await inspectMainImageSceneAdherence") < assetsSource.lastIndexOf("finalizeProductFolders(stagedFiles"),
  "Local vision scene adherence must be inspected before shop product folders are finalized."
);
assert.doesNotMatch(assetsSource, /await assertMainImageSceneAdherence/);
assert.match(assetsSource, /scene adherence advisory recorded without blocking delivery/);
const plannerSource = fs.readFileSync("src/autolist/qwen-scene-planner.ts", "utf8");
assert.match(plannerSource, /requireLocalOllamaHost/);
const doctorSource = fs.readFileSync("src/cli/doctor.ts", "utf8");
assert.match(doctorSource, /assertLocalVisionModelContract/);
assert.match(doctorSource, /\/api\/show/);
const visionModelFile = fs.readFileSync("ops/ollama/Modelfile.qwen3-vl-8b-instruct", "utf8");
assert.match(visionModelFile, /^FROM qwen3-vl:8b$/m);
assert.match(visionModelFile, /^RENDERER qwen3-vl-instruct$/m);
assert.match(visionModelFile, /^PARSER qwen3-vl-instruct$/m);

console.log("main image local vision scene adherence rule passed");
