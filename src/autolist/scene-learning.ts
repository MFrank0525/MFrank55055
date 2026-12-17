import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { type RatedScene, eligible } from "./scene-selection-rules.js";

export const library = path.join(os.homedir(), "MFrank55055-scene-models", "learning");
export const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export const productKey=(product:string)=>digest(product.trim().toLowerCase());
export const isHoldout=(key:string)=>parseInt(key.slice(0,8),16)%5===0;
export interface SceneCase {
  product: string; task: string; version: string; model: string; prompt: string;
  ranker?: string; promptHash: string; batch?: string; record?: string; taskId: string; revision: string;
  trial?: import("./scene-experience.js").Trial;
  challengers?: Record<string,{caseId:string;id:string;source:string}>;
  lesson?: {
    parent: string; source: "deepseek-web" | "deepseek-archive"; fingerprint: string;
    references: string[]; origins: Record<string, {source:"original"|"teacher"|"practice"; index:number}>;
  };
  reviewed: RatedScene[]; selected: string[]; rejected: string[];
}
export interface Feedback { caseId: string; id: string; verdict: "accept" | "reject"; reason: string }
export function saveCase(root: string, data: SceneCase) {
  const key = digest(JSON.stringify(data));
  atomicWriteJson(path.join(root, "cases", key + ".json"), data);
  return key;
}

export function loadCase(root: string, key: string): SceneCase {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("Invalid case id");
  const c = JSON.parse(fs.readFileSync(path.join(root, "cases", key + ".json"), "utf8"));
  if (digest(JSON.stringify(c)) !== key) throw new Error("Case checksum mismatch");
  return c;
}

function indexFile(root:string,task:string,version:string) {
  return path.join(root,"memory",digest(JSON.stringify([version,task]))+".json");
}

export function feedbackStamp(root:string){
  const dir=path.join(root,"feedback");
  return fs.existsSync(dir)?fs.statSync(dir,{bigint:true}).mtimeNs.toString():"empty";
}

export function reviewCase(root: string, f: Feedback) {
  const c = loadCase(root, f.caseId);
  const item = c.reviewed.find(r => r.id === f.id);
  if (!item || !["accept","reject"].includes(f.verdict) || !f.reason.trim() || f.reason.length > 200 ||
      (f.verdict === "accept" && !eligible(item))) throw new Error("Invalid feedback or ineligible scene");
  const name=digest(f.caseId + ":" + f.id) + ".json";
  atomicWriteJson(path.join(root, "feedback", name), {
    caseId: f.caseId, id: f.id, verdict: f.verdict, reason: f.reason, time: new Date().toISOString()
  });
  const file=indexFile(root,c.task,c.version);
  const previous:string[]=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):[];
  const names=[name,...previous.filter(n=>n!==name)];
  const rows=feedbackRows(root,names);
  const latest=["accept","reject"].flatMap(label=>rows.filter(r=>r.f.verdict===label).slice(0,3)
    .map(r=>digest(r.f.caseId+":"+r.f.id)+".json"));
  atomicWriteJson(file,latest);
  if(c.lesson){
    const parent=loadCase(root,c.lesson.parent);
    const file=shortlist(root,parent);
    const current:string[]=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):[];
    const refs=feedbackRows(root,[name,...current.filter(n=>n!==name)])
      .filter(r=>r.f.verdict==="accept" && eligible(r.item))
      .sort((a,b)=>b.item.total-a.item.total).slice(0,5);
    atomicWriteJson(file,refs.map(r=>digest(r.f.caseId+":"+r.f.id)+".json"));
  }
}

export function feedbackRows(root: string, names?:string[]) {
  const dir = path.join(root, "feedback");
  if (!fs.existsSync(dir)) return [];
  return (names ?? fs.readdirSync(dir).filter(n=>n.endsWith(".json"))).map(name => {
    if(!/^[a-f0-9]{64}\.json$/.test(name))throw Error("Invalid feedback file");
    const f: Feedback & {time:string} = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
    const c = loadCase(root, f.caseId);
    const item = c.reviewed.find(r => r.id === f.id);
    if (!item || !Number.isFinite(Date.parse(f.time)) || (f.verdict === "accept" && !eligible(item)) || name !== digest(f.caseId + ":" + f.id) + ".json" || !["accept","reject"].includes(f.verdict)) {
      throw new Error("Invalid feedback lineage");
    }
    return { c, f, item };
  });
}

// Never feed free-form reviewer notes, product names or marketing copy back into generation.
export function recall(root: string, task: string, version: string) {
  let rows: ReturnType<typeof feedbackRows>;
  try {
    const file=indexFile(root,task,version);
    if(!fs.existsSync(file))return "";
    const names=JSON.parse(fs.readFileSync(file,"utf8"));
    if(!Array.isArray(names)||names.length>6)throw Error("Invalid memory index");
    rows = feedbackRows(root,names).filter(r => r.c.task === task && r.c.version === version)
      .sort((a,b) => a.f.time.localeCompare(b.f.time));
  } catch (error) {
    console.warn("Scene feedback unavailable, disabling example retrieval:", String(error));
    return "";
  }
  const examples = ["accept","reject"].flatMap(label => rows.filter(r => r.f.verdict === label)
    .slice(-3).map(({item}) => ({ verdict: label, moment: item.scene.consumerMoment, environment: item.scene.environment, action: item.scene.interaction })));
  return examples.length ? "同任务人工复核样例，只参考活动关系，不照抄。accept可参考，reject避免。\n" + JSON.stringify(examples) : "";
}

type Identity=Pick<SceneCase,"record"|"task"|"product"|"version"|"revision">;
function shortlist(root:string,c:Identity){
  return path.join(root,"shortlists",digest(JSON.stringify([c.record,c.task,c.product,c.version,c.revision]))+".json");
}
export function approvedCandidates(root:string,identity:Identity){
  try{
    const file=shortlist(root,identity);
    if(!identity.record || !fs.existsSync(file))return [];
    const names=JSON.parse(fs.readFileSync(file,"utf8"));
    if(!Array.isArray(names)||names.length>5)throw Error("Invalid shortlist");
    return feedbackRows(root,names).flatMap(({c,f,item})=>{
      if(f.verdict!=="accept"||!eligible(item)||!c.lesson)return [];
      const parent=loadCase(root,c.lesson.parent);
      if(parent.lesson || shortlist(root,parent)!==file || c.revision!==parent.revision ||
        c.product!==parent.product || c.version!==parent.version || c.task!==parent.task)return [];
      return [{scene:item.scene,ref:{caseId:f.caseId,id:f.id,source:c.lesson.origins[f.id].source}}];
    });
  }catch(error){
    console.warn("Approved alternatives unavailable, using local candidates",String(error));
    return [];
  }
}
