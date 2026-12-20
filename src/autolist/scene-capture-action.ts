import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { digest, loadCase, saveCase, type SceneCase } from "./scene-learning.js";
import { modelBusy } from "./scene-priority-action.js";
import { existingQuestion, QuestionNotQueued, queueQuestion, webDirectory, webQuestionKey } from "./scene-web-queue.js";

type Source = Pick<SceneCase, "batch" | "record" | "taskId" | "revision">;
type Outcome =
  | { stage: "case"; caseId?: string; teacher: "queued" | "failed" | "disabled" | "no-case";
      unpublished?:string; recovered?:true }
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
export const retryDir=(root:string)=>path.join(root,"pending-scene-questions");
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
  if(outcome.stage==="case"&&outcome.unpublished){
    // Keep only a local pointer to the original failure. A vault restore
    // must never recreate a ticket from old receipts.
    const queue=retryDir(root);
    await fs.mkdir(queue,{recursive:true,mode:0o700});
    try{await fs.link(file,path.join(queue,outcome.unpublished+".json"));}
    catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;}
  }
}
function note(root: string, c: Source, outcome: Outcome) {
  const work=write(root,c,outcome).catch(()=>console.warn("Production learning receipt unavailable."));
  pending.add(work);
  void work.then(()=>pending.delete(work));
}

export function captureCase(root:string,c:SceneCase,teach=false) {
  let caseId: string | undefined;
  let unpublished: string | undefined;
  let teacher: Extract<Outcome,{stage:"case"}>["teacher"]="no-case";
  try {
    caseId=saveCase(root,c);
    teacher="disabled";
    if (teach && c.record && c.batch) {
      teacher="failed";
      queueQuestion(root,caseId);
      teacher="queued";
    }
  } catch (error) {
    if(error instanceof QuestionNotQueued)unpublished=error.key;
    console.warn(caseId ? "Scene teacher queue unavailable." : "Scene learning archive unavailable.");
  }
  note(root,c,{stage:"case",caseId,teacher,unpublished});
  return caseId;
}

// One local enqueue per idle pass. Never submit a question here or replace
// a browser job, including a held question or an unconfirmed dispatch.
export async function recoverCaptureQuestion(root:string,signal:AbortSignal){
  const dir=retryDir(root);
  const busy=()=>signal.aborted||modelBusy(root,120000)||existsSync(path.join(webDirectory(root),"pause"));
  if(busy())return "busy";
  if(!existsSync(dir))return "empty";
  let status="empty";
  for(const name of await fs.readdir(dir)){
    if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
    if(busy())return "busy";
    const marker=path.join(dir,name);
    const claimed=marker+".claimed";
    let c:SceneCase,caseId:string;
    try{
      const text=await fs.readFile(marker,"utf8");
      const event:Capture=JSON.parse(text);
      if(event.stage!=="case"||event.teacher!=="failed"||!event.caseId||event.unpublished+".json"!==name||
        text!==await fs.readFile(path.join(root,"production-capture",digest(text)+".json"),"utf8"))
        throw Error("Invalid queue receipt");
      caseId=event.caseId;
      c=loadCase(root,caseId);
      if(!event.source||event.source!==captureKey(c)||webQuestionKey(c)!==event.unpublished||existsSync(claimed))
        throw Error("Unconfirmed queue source");
      existingQuestion(root,event.unpublished);
      (await import("./scene-lesson-action.js")).teacherRequest(root,caseId);
    }catch{status="invalid";continue;}
    if(busy())return "busy";
    // Claim before publication. After a crash or an ambiguous write, only a
    // known pre-publication failure can put the pointer back in the queue.
    await fs.rename(marker,claimed);
    if(busy()){await fs.rename(claimed,marker);return "busy";}
    try{
      const key=queueQuestion(root,caseId);
      if(!existingQuestion(root,key))throw Error("Missing scene question");
    }
    catch(error){
      if(!(error instanceof QuestionNotQueued))throw error;
      await fs.rename(claimed,marker);
      return "retry";
    }
    await write(root,c,{stage:"case",caseId,teacher:"queued",recovered:true});
    await fs.unlink(claimed);
    return "recovered";
  }
  return status;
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
