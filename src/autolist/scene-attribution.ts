import fs from "node:fs";
import path from "node:path";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { type CompletedProductEvidence, loadCompletedProductEvidenceForBatch } from "./completion-evidence.js";
import { publishTargetKey } from "./publish-identity.js";
import { readImageSet } from "./scene-feedback-action.js";
import { loadCase } from "./scene-learning.js";
import { compareCovers, mainShop, snapshot, type Cover } from "./scene-compass.js";

type Link = {set: string; slot: number; imageDigest: string; score: number | null};
type Candidate = {target: string; link?: Link};
const chinaDay = (t: string) => new Date(Date.parse(t) + 8 * 3600000).toISOString().slice(0,10);

function linkFor(root: string, e: CompletedProductEvidence, folder: string, slot: number): Link | undefined {
  const files = e.task.mainImageArtifact;
  const set = files?.sceneImageSet;
  if (!files || !set || files.simulated || files.generatedFiles.length !== 20) return;
  const [image, duplicate] = files.generatedFiles.filter(f => f.productFolder === folder);
  if (!image?.publishImageDigest || duplicate) return;
  const {caseId,records,recordedAt} = readImageSet(root,set);
  const c = loadCase(root,caseId);
  const shot = records[slot-1];
  if (caseId !== e.task.scenePlanArtifact?.caseId || c.lesson || c.batch !== e.batchFingerprint ||
      c.taskId !== e.task.taskId || c.record !== e.recordId || !(Date.parse(recordedAt) <= Date.parse(e.createdAt)) ||
      shot?.slot !== slot || shot.shop !== mainShop.shopCode || shot.round !== image.promptIndex ||
      c.selected[shot.round-1] !== shot.id || shot.imageDigest !== image.publishImageDigest) return;
  return {set,slot,imageDigest:shot.imageDigest,score:shot.audit?.score?.total ?? null};
}

// Exact titles only produce candidates. The weekly cover and exposure controls
// must be independently attested before a candidate can affect training.
export function weeklyCandidates(root: string, completed: string, week: string) {
  const {summary,rows} = snapshot(root,week);
  const byTitle = new Map<string,Candidate[]>();
  const counts = new Map<string,number>();
  for (const row of rows) counts.set(row.title, (counts.get(row.title) || 0) + 1);
  let inspected=0;
  for (const dir of fs.existsSync(completed) ? fs.readdirSync(completed,{withFileTypes:true}) : []) {
    if (!dir.isDirectory()) continue;
    for (const e of loadCompletedProductEvidenceForBatch(completed,decodeURIComponent(dir.name))) {
      inspected++;
      const task=e.task;
      if (task.status !== "done" || task.feishuProductRecord?.recordId !== e.recordId ||
          task.publishArtifact?.simulated !== false || !Number.isFinite(Date.parse(e.createdAt)) ||
          chinaDay(e.createdAt) >= summary.from) continue;
      for (const m of e.manifestEntries) {
        const id=m.targetIdentity;
        if (id?.shopCode !== mainShop.shopCode || id.batchFingerprint !== e.batchFingerprint ||
            id.taskId !== task.taskId || id.recordId !== e.recordId || id.watermarkNo !== m.watermarkNo ||
            id.watermarkNo < 1 || id.watermarkNo > 20 || !Number.isInteger(id.watermarkNo) ||
            m.targetKey !== publishTargetKey(id) || m.status !== "published" ||
            !["publish_signal_confirmed","list_verified"].includes(m.finalVerifyStatus)) continue;
        const [sheet,duplicate] = task.titleSheetArtifact?.generatedFiles.filter(f=>f.distributedTo===m.productFolder) || [];
        if (duplicate || !sheet?.title || !counts.has(sheet.title)) continue;
        const bucket = byTitle.get(sheet.title) || [];
        bucket.push({target:m.targetKey,link:linkFor(root,e,m.productFolder,id.watermarkNo)});
        byTitle.set(sheet.title,bucket);
      }
    }
  }
  const matches=rows.map(({listing,title,impressions,clicks,ctr,conversion,orders,paid,refund,spend})=>{
    const choices=byTitle.get(title) || [];
    const candidate = counts.get(title)===1 && choices.length===1 ? choices[0] : undefined;
    const status = candidate ? (candidate.link ? "pending-cover" : "missing-evidence") :
      choices.length ? "ambiguous" : "unmatched";
    return {listing,title,impressions,clicks,ctr,conversion,orders,paid,refund,spend,status,candidate};
  });
  const stats = {week,from:summary.from,to:summary.to,inspected,listings:rows.length,
    pending:matches.filter(m=>m.status==="pending-cover").length,
    missing:matches.filter(m=>m.status==="missing-evidence").length,
    ambiguous:matches.filter(m=>m.status==="ambiguous").length,
    unmatched:matches.filter(m=>m.status==="unmatched").length};
  return {stats,matches};
}

export function reconcileWeek(root:string, completed:string, week:string) {
  const result=weeklyCandidates(root,completed,week);
  atomicWriteJson(path.join(root,"reports","attribution-"+week+".json"),result);
  return result;
}

// Never infer a stable cover, price, traffic mix or listing ID from the title.
export function attributePair(root:string, completed:string, pair:{old:Cover; next:Cover}) {
  const {old,next}=pair;
  function bind(c:Cover,required:boolean) {
    const {matches}=weeklyCandidates(root,completed,c.week);
    const shot=matches.find(m=>m.listing===c.listing)?.candidate?.link;
    if (!shot || shot.imageDigest!==c.imageDigest) {
      if (required || c.set!==undefined || c.slot!==undefined) throw Error("No unique matching published cover");
      return c;
    }
    if ((c.set!==undefined && c.set!==shot.set) || (c.slot!==undefined && c.slot!==shot.slot)) {
      throw Error("Conflicting published image slot");
    }
    return {...c,set:shot.set,slot:shot.slot};
  }
  return compareCovers(root,{old:bind(old,false),next:bind(next,true)});
}
