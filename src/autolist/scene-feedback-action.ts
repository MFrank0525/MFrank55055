import { scorePoster } from "./poster-score-rules.js";
import fs from "node:fs";
import path from "node:path";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { loadCase, digest } from "./scene-learning.js";
import { LOCAL_QWEN_VISION_MODEL, MAIN_IMAGE_SCENE_ADHERENCE_GATE_VERSION, type MainImageSceneAdherenceReport } from "./main-image-scene-adherence-rules.js";

import { diversityBySlot, type MainImageVisualQualityReport } from "./main-image-visual-quality-action.js";
export interface SceneSlot {
  slot: number;
  round: number;
  shop: string;
  rawImageDigest?: string;
  imageDigest: string;
  prompt: string;
}
export function recordSceneImages(root: string, caseId: string,
  source: {batch?: string; record?: string; taskId: string; revision: string; prompts: string[]; qualityReport?: MainImageVisualQualityReport},
  slots: SceneSlot[], report?: MainImageSceneAdherenceReport) {
  const c = loadCase(root, caseId);
  if (!c.batch || !c.record || c.batch !== source.batch || c.record !== source.record ||
      c.taskId !== source.taskId || c.revision !== source.revision || c.selected.length !== 5 ||
      slots.length !== 20 || source.prompts.length !== 5 || c.promptHash !== digest(JSON.stringify(source.prompts))) {
    throw new Error("Scene feedback identity mismatch");
  }
  const diversity=diversityBySlot(source.qualityReport,slots.length);
  const indices = [...(report?.items || []), ...(report?.failures || [])].map(r => r.imageIndex);
  const covered = new Set(indices);
  const complete = indices.length === slots.length && slots.every(s => covered.has(s.slot));
  const records = slots.map((s, i) => {
    const id = c.selected[s.round-1];
    if (s.slot !== i+1 || s.round !== Math.floor(i/4)+1 || !id || !s.shop || !s.prompt ||
        !/^[0-9a-f]{64}$/.test(s.imageDigest)) throw new Error("Invalid scene feedback slot");
    const audit = report?.items.find(r => r.imageIndex === s.slot && r.scenePrompt === source.prompts[s.round-1]);
    const verified=complete && report?.gateVersion===MAIN_IMAGE_SCENE_ADHERENCE_GATE_VERSION &&
      report.model===LOCAL_QWEN_VISION_MODEL && audit?.model===report.model;
    return { ...s, id, audit: audit ? {
      verified,diverse:diversity[i],interactionMatch:audit.interactionMatch,brandFrameClear:audit.brandFrameClear,
      brandFrameBreathingRoom:audit.brandFrameBreathingRoom,
      observedInteraction: audit.observedInteraction,
      productMatchesReference: audit.productMatchesReference,
      copyMatch: Array.isArray(audit.copyIssues) && audit.copyIssues.length === 0,
      copyIssues: audit.copyIssues,
      observedCopy: audit.observedCopy,
      copyReview: audit.copyReview,
      art: audit.art,
      score: verified && audit.art ? scorePoster(audit, diversity[i]) : null,
      independentOcrLines: audit.independentOcrLines,
      productDominant: audit.productDominant, productVisible: audit.productVisible,
      needMatch: audit.needMatch, environmentMatch: audit.environmentMatch,
      location: audit.observedLocationConcept, reasons: audit.reasons
    } : null };
  });
  const key = digest(JSON.stringify([caseId, slots]));
  const file=path.join(root,"images",key+".json");
  const prior=fs.existsSync(file)?readImageSet(root,key):undefined;
  const recordedAt=prior?.recordedAt??new Date().toISOString();
  const evidence={caseId,records,recordedAt};
  const checksum=digest(JSON.stringify(evidence));
  if(prior){
    const previous=digest(JSON.stringify(prior));
    // Replaying the same paid slots must not invalidate the idle worker's input stamp.
    if(previous===checksum)return key;
    // Retain every distinct review under the backup tree. Only the latest
    // top-level record is eligible for training, even if a recheck failed.
    const history=path.join(root,"images","history",key,previous+".json");
    fs.mkdirSync(path.dirname(history),{recursive:true,mode:0o700});
    try { fs.linkSync(file,history); }
    catch(error){
      if((error as NodeJS.ErrnoException).code!=="EEXIST" ||
        !fs.readFileSync(history).equals(fs.readFileSync(file)))throw error;
    }
  }
  atomicWriteJson(file, {...evidence,checksum});
  return key;
}

export function readImageSet(root:string,set:string){
  if(!/^[a-f0-9]{64}$/.test(set))throw Error("Bad set");
  const {caseId,records,recordedAt,checksum}=JSON.parse(fs.readFileSync(path.join(root,"images",set+".json"),"utf8"));
  if(!Array.isArray(records)||records.length!==20||checksum!==digest(JSON.stringify({caseId,records,recordedAt}))||
     set!==digest(JSON.stringify([caseId,records.map(({audit,id,...slot})=>slot)])))throw Error("Image evidence checksum");
  return {caseId,records,recordedAt};
}

export interface Performance {
  set: string; slot: number; shop: string; imageDigest: string; listing: string;
  day: string; channel: string; priceFen: number; impressions: number;
  clicks: number; carts: number; orders: number; revenueFen: number; refunds: number;
}
export function recordPerformance(root: string, p: Performance) {
  if (!/^[0-9a-f]{64}$/.test(p.set) || !Number.isSafeInteger(p.slot) ||
      !/^\d{4}-\d\d-\d\d$/.test(p.day) || new Date(p.day).toISOString().slice(0,10)!==p.day ||
      !p.channel?.trim() || !p.listing?.trim()) throw new Error("Invalid performance identity");
  const {caseId, records} = readImageSet(root,p.set);
  const c = loadCase(root,caseId);
  const item = records[p.slot-1];
  if (!item || item.slot !== p.slot || item.shop !== p.shop || item.imageDigest !== p.imageDigest ||
      item.id !== c.selected[item.round-1]) throw new Error("Performance slot mismatch");
  if (![p.priceFen,p.impressions,p.clicks,p.carts,p.orders,p.revenueFen,p.refunds].every(n => Number.isSafeInteger(n) && n>=0) ||
      p.priceFen === 0 || p.clicks > p.impressions || p.refunds > p.orders) throw new Error("Invalid performance counts");
  const key = digest(JSON.stringify([p.shop,p.listing,p.day,p.channel]));
  const file = path.join(root,"metrics",key+".json");
  if (fs.existsSync(file)) {
    const prior = JSON.parse(fs.readFileSync(file,"utf8"));
    if (prior.set !== p.set || prior.slot !== p.slot) throw new Error("Listing day already linked to a different image");
  }
  const { set, slot, shop, imageDigest, listing, day, channel, priceFen, impressions,
    clicks, carts, orders, revenueFen, refunds } = p;
  const row = {set, slot, shop, imageDigest, listing, day, channel, priceFen, impressions,
    clicks, carts, orders, revenueFen, refunds, caseId,sceneId:item.id,ctr:p.impressions?p.clicks/p.impressions:null,
    ordersPerClick:p.clicks?p.orders/p.clicks:null,refundRate:p.orders?p.refunds/p.orders:null};
  atomicWriteJson(file,row);
  return row;
}
