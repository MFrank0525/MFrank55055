import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {digest, loadCase, type SceneCase} from "./scene-learning.js";

export const webDirectory=(root:string)=>path.join(root,"web-teacher");

// Only preparation can prove that no question was published to the worker.
export class QuestionNotQueued extends Error {
  constructor(readonly key:string){ super("Local scene question not queued"); }
}

// A new batch or a planning retry does not create a new question for unchanged facts.
export function webQuestionKey(c:SceneCase):string {
  if(c.lesson || !c.batch || !c.record || !c.revision || !c.taskId || /^(trial|lesson|simulate)-/.test(c.taskId))
    throw Error("not-production");
  return digest(JSON.stringify([c.record,c.product,c.task,c.version,c.revision]));
}

export function existingQuestion(root:string,key:string){
  if(!/^[a-f0-9]{64}$/.test(key))throw Error("Invalid scene question");
  const file=path.join(webDirectory(root),"questions",key+".json");
  if(!fs.existsSync(file))return;
  const q=JSON.parse(fs.readFileSync(file,"utf8"));
  if(q.key!==key||q.kind!==undefined||webQuestionKey(loadCase(root,q.caseId))!==key||
    !["ready","waiting","held","received","rejected"].includes(q.phase))throw Error("Unverified scene question");
  return q;
}

export function queueQuestion(root:string,caseId:string){
  const key=webQuestionKey(loadCase(root,caseId));
  const dir=path.join(webDirectory(root),"questions");
  const file=path.join(dir,key+".json");
  // Publish a fully-written job once, without replacing a previous dispatch receipt.
  const tmp=path.join(dir,randomUUID()+".tmp");
  try{
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    if(fs.existsSync(file))return key;
    fs.writeFileSync(tmp,JSON.stringify({key,caseId,phase:"ready",created:Date.now()}),{flag:"wx",mode:0o600});
  }catch{ throw new QuestionNotQueued(key); }
  try{fs.linkSync(tmp,file);}
  catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;}
  finally{fs.unlinkSync(tmp);}
  return key;
}
