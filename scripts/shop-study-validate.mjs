import fs from "node:fs";
import path from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {reviewFile,reviewLabel,eligible,reviewVersion} from "./shop-study-quality.mjs";
import {load,save,root,vault,background} from "./shop-study-collect.mjs";

const run=promisify(execFile);
const cover=hash=>{
  if(!/^[a-f0-9]{64}$/.test(hash))throw Error("invalid cover ID");
  for(const dir of [root,vault]){
    const file=path.join(dir,"covers",hash);
    if(fs.existsSync(file)&&createHash("sha256").update(fs.readFileSync(file)).digest("hex")===hash)return file;
  }
  throw Error("unverified cover");
};
export function validatedStudy(lesson){
  if(!lesson?.image||!lesson.study)return;
  const review=load(reviewFile(lesson));
  if(eligible(lesson,review))return {...lesson.study,points:review.points};
}
export async function validatePending(signal,limit=240){
  const {orderedReports}=await import("./shop-study-learn.mjs");
  const stores=orderedReports(load("sequence.json"));
  const rows=new Map();
  for(const shop of stores){
    if(shop.compass===null)continue;
    for(const row of shop.rows){
      const lesson=load("lessons/"+digest(row.img.split("/").pop())+".json");
      if(!lesson||rows.has(lesson.image))continue;
      const original=load("vision/"+lesson.image+".json");
      if(!original||original.image!==lesson.image||JSON.stringify(original.study)!==JSON.stringify(lesson.study))continue;
      rows.set(lesson.image,{lesson:original,code:shop.code});
    }
  }
  const queue=[],reasons={},counts={};
  function count(code,review){
    const stats=counts[code]??={usable:0,disputed:0,removed:0};
    if(review.usable){stats.usable++;stats.removed+=review.removed??0}
    else{stats.disputed++;reasons[review.reason]=(reasons[review.reason]??0)+1}
  }
  for(const item of rows.values()){
    const prior=load(reviewFile(item.lesson));
    if(prior)count(item.code,prior);
    else queue.push(item);
  }
  let processed=0,failures=0;
  const batch=queue.slice(0,limit);
  for(let i=0;i<batch.length;i+=24){
    signal.throwIfAborted();
    const items=batch.slice(i,i+24);
    const images=items.map(x=>cover(x.lesson.image));
    const {stdout}=await run("/usr/bin/swift",["scripts/shop-study-ocr.swift",...images],
      {signal,timeout:90000,maxBuffer:8*1024*1024});
    const results=stdout.trim().split("\n").map(x=>JSON.parse(x));
    if(results.length!==items.length)throw Error("OCR batch size mismatch");
    if(results.length>1&&results.every(x=>x===null))throw Error("Apple Vision unavailable");
    for(const [j,{lesson,code}] of items.entries()){
      signal.throwIfAborted();
      const valid=Array.isArray(results[j]);
      if(!valid)failures++;
      const review=reviewLabel(lesson,valid?results[j]:[]);
      save(reviewFile(lesson),{...review,at:Date.now(),observations:valid?results[j].length:0});
      count(code,review);
      processed++;
    }
  }
  const record={version:reviewVersion,at:Date.now(),counts,reasons,processed,failures,remaining:queue.length-processed,total:rows.size};
  save("quality-status.json",record);
  return record;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  console.log(await background(signal=>validatePending(signal,5000),2400000));
}
