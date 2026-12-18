// Offline paired benchmark. The model sees only the reference, poster and scene.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { posterAuditPrompt, RESPONSE_SCHEMA } from "../dist/src/autolist/main-image-scene-adherence-action.js";
import { LOCAL_QWEN_VISION_MODEL, validateMainImageSceneAdherencePayload } from "../dist/src/autolist/main-image-scene-adherence-rules.js";
import { requestLocalVisionStructuredJson, assertLocalVisionModelAvailable, COPY_REVIEW_MODEL } from "../dist/src/autolist/local-vision-ollama-contract.js";
import { requireLocalOllamaHost } from "../dist/src/autolist/local-ollama-rules.js";
import { atomicWriteJson } from "../dist/src/utils/atomic-file.js";
import { library } from "../dist/src/autolist/scene-learning.js";
import { foreground, modelBusy } from "../dist/src/autolist/scene-priority-action.js";

const host = requireLocalOllamaHost(process.env.OLLAMA_HOST);
const models = [LOCAL_QWEN_VISION_MODEL, COPY_REVIEW_MODEL];
const hash = value => createHash("sha256").update(value).digest("hex");
const manifest = fs.readFileSync(process.argv[2],"utf8");
const samples = JSON.parse(manifest);
if (!Array.isArray(samples) || !samples.length || new Set(samples.map(s=>s.name)).size !== samples.length)
  throw Error("Supply unique sample names");
const output = path.join(library, "reports", "benchmark-"+hash(manifest).slice(0,16)+".json");
const rows = [];
for (const model of models) {
  await assertLocalVisionModelAvailable({host,model,signal:AbortSignal.timeout(10000)});
}
const cases = samples.map(s=>{
  if (typeof s.referenceMatch !== "boolean" || !s.location || ![true,false,null].includes(s.human) ||
    !s.approved.headline || !s.approved.subtitle || s.approved.sellingPoints.length!==5) throw Error("Missing annotations");
  const images = [s.reference,s.poster].map(f=>fs.readFileSync(f));
  const message = {role:"user",content:posterAuditPrompt(s.scene,!!s.frame),images:images.map(b=>b.toString("base64"))};
  return {s,message,inputHash:hash(JSON.stringify(message))};
});
function summary() {
  return models.map(model=>{
    const group=rows.filter(r=>r.model===model);
    const score=key=>[group.filter(r=>r[key]===true).length,group.filter(r=>r[key]!==null).length];
    return {model,completed:group.filter(r=>!r.error).length,attempts:group.length,
      copy:score("copy"),location:score("location"),human:score("human"),reference:score("reference"),
      elapsedSeconds:Math.round(group.reduce((n,r)=>n+r.ms,0)/100)/10};
  });
}
for (const [i,{s,message,inputHash}] of cases.entries()) {
  for (const model of (i%2 ? [...models].reverse() : models)) {
    if (modelBusy(library,0)) throw Error("Production has priority");
    const start = Date.now();
    const row={name:s.name,inputHash,model,human:s.human===null?null:false};
    try {
      const response = await foreground(library,()=>requestLocalVisionStructuredJson({
        host, model, prompt: message.content, images: message.images, format: RESPONSE_SCHEMA,
        signal: AbortSignal.timeout(150000)
      }));
      const result=validateMainImageSceneAdherencePayload(response.payload,s.approved,s.scene);
      Object.assign(row,{result,copy:result.copyIssues.length===0,location:result.observedLocationConcept===s.location,
        human:s.human===null?null:(result.observedInteraction==="human_action")===s.human,
        reference:result.productMatchesReference===s.referenceMatch});
    } catch(error) { row.error=String(error).slice(0,180); }
    row.ms=Date.now()-start;
    rows.push(row);
    atomicWriteJson(output,{at:new Date().toISOString(),summary:summary(),rows});
    console.log(row.name,model,row.ms,row.error||row.result.copyIssues.length);
  }
}
console.log(output,JSON.stringify(summary()));
