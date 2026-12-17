import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root=path.join(os.homedir(),"MFrank55055-scene-models","learning");
const dir=path.join(root,"pending");
const modified=file=>fs.existsSync(file)?fs.statSync(file).mtimeMs:0;
const review=path.join(root,"场景复核.html");
const outdated=()=>Math.max(...["cases","feedback"].map(d=>modified(path.join(root,d))))>modified(review);
const queued=fs.existsSync(dir)&&fs.readdirSync(dir).some(f=>f.endsWith(".json"));
const cases=path.join(root,"cases");
const unseen=fs.existsSync(cases)&&fs.readdirSync(cases).some(f=>f.endsWith(".json")&&!fs.existsSync(path.join(root,"second-review",f)));
const images=fs.existsSync(path.join(root,"images"));
if(queued || outdated() || unseen || images){
  const {modelBusy}=await import("../dist/src/autolist/scene-priority-action.js");
  if(!modelBusy(root)){
    if(queued){
      const {drainOne}=await import("../dist/src/autolist/scene-queue-action.js");
      await drainOne(root);
    }else if(unseen){
      const {evolveOne}=await import("../dist/src/autolist/scene-evolution-action.js");
      await evolveOne(root);
    }else if(images){
      const {autoTrain}=await import("./scene-auto-train.mjs");
      await autoTrain(root);
      const {rollout}=await import("./scene-rollout.mjs");
      await rollout(root);
    }
    if(outdated()&&!modelBusy(root))execFileSync(process.execPath,["scripts/scene-learning.mjs","review"],{timeout:60000});
  }
}
