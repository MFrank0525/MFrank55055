import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { type RatedScene, eligible } from "./scene-selection-rules.js";

export const library = path.join(os.homedir(), "MFrank55055-scene-models", "learning");
export const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export interface SceneCase {
  product: string; task: string; version: string; model: string; prompt: string;
  ranker?: string; promptHash: string; batch?: string; record?: string; taskId: string; revision: string;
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

export function reviewCase(root: string, f: Feedback) {
  const c = loadCase(root, f.caseId);
  const item = c.reviewed.find(r => r.id === f.id);
  if (!item || !["accept","reject"].includes(f.verdict) || !f.reason.trim() || f.reason.length > 200 ||
      (f.verdict === "accept" && !eligible(item))) throw new Error("Invalid feedback or ineligible scene");
  atomicWriteJson(path.join(root, "feedback", digest(f.caseId + ":" + f.id) + ".json"), {
    caseId: f.caseId, id: f.id, verdict: f.verdict, reason: f.reason, time: new Date().toISOString()
  });
}

export function feedbackRows(root: string) {
  const dir = path.join(root, "feedback");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(n => n.endsWith(".json")).map(name => {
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
    rows = feedbackRows(root).filter(r => r.c.task === task && r.c.version === version)
      .sort((a,b) => a.f.time.localeCompare(b.f.time));
  } catch (error) {
    console.warn("Scene feedback unavailable, disabling example retrieval:", String(error));
    return "";
  }
  const examples = ["accept","reject"].flatMap(label => rows.filter(r => r.f.verdict === label)
    .slice(-3).map(({item}) => ({ verdict: label, moment: item.scene.consumerMoment, action: item.scene.interaction })));
  return examples.length ? "同任务人工复核样例，只参考活动关系，不照抄。accept可参考，reject避免。\n" + JSON.stringify(examples) : "";
}
