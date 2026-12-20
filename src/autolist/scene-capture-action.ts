import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { digest, saveCase, type SceneCase } from "./scene-learning.js";
import { queueQuestion } from "./scene-web-queue.js";

type Source = Pick<SceneCase, "batch" | "record" | "taskId" | "revision">;
type Outcome =
  | { stage: "case"; caseId?: string; teacher: "queued" | "failed" | "disabled" | "no-case" }
  | { stage: "images"; caseId?: string; set?: string };
export type Capture = Outcome & { at: number; source: string };
export function captureKey(c: Source) {
  if (!c.batch || !c.record || !c.taskId || !c.revision || /^(trial|lesson|simulate)-/.test(c.taskId)) return;
  return digest(JSON.stringify([c.batch,c.record,c.taskId,c.revision]));
}

// A delivery must not wait for bookkeeping or expose a product, prompt, path or
// browser exception. An interrupted .tmp is never evidence of a completed step.
const pending = new Set<Promise<void>>();
export const flushCaptures = () => Promise.all([...pending]);
async function write(root: string, c: Source, outcome: Outcome) {
  const source=captureKey(c);
  if (!source) return;
  const event: Capture = {at:Date.now(),source,...outcome};
  const text=JSON.stringify(event);
  const dir=path.join(root,"production-capture");
  const file=path.join(dir,digest(text)+".json");
  const temp=path.join(dir,randomUUID()+".tmp");
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  await fs.writeFile(temp,text,{flag:"wx",mode:0o600});
  try { await fs.rename(temp,file); }
  catch (error) { await fs.unlink(temp).catch(()=>{}); throw error; }
}
function note(root: string, c: Source, outcome: Outcome) {
  const work=write(root,c,outcome).catch(()=>console.warn("Production learning receipt unavailable."));
  pending.add(work);
  void work.then(()=>pending.delete(work));
}

export function captureCase(root:string,c:SceneCase,teach=false) {
  let caseId: string | undefined;
  let teacher: Extract<Outcome,{stage:"case"}>["teacher"]="no-case";
  try {
    caseId=saveCase(root,c);
    teacher="disabled";
    if (teach && c.record && c.batch) {
      teacher="failed";
      queueQuestion(root,caseId);
      teacher="queued";
    }
  } catch {
    console.warn(caseId ? "Scene teacher queue unavailable." : "Scene learning archive unavailable.");
  }
  note(root,c,{stage:"case",caseId,teacher});
  return caseId;
}

export function captureImages(root:string,c:Source,caseId:string|undefined,save:(id:string)=>string) {
  const id=caseId && /^[a-f0-9]{64}$/.test(caseId) ? caseId : undefined;
  let set: string | undefined;
  if (id) {
    try { set=save(id); }
    catch { console.warn("Scene feedback archive unavailable."); }
  }
  note(root,c,{stage:"images",caseId:id,set});
  return set;
}
