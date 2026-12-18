import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {digest, loadCase, type SceneCase} from "./scene-learning.js";

export const webDirectory=(root:string)=>path.join(root,"web-teacher");

// A new batch or a planning retry does not create a new question for unchanged facts.
export function webQuestionKey(c:SceneCase):string {
  if(c.lesson || !c.batch || !c.record || !c.revision || !c.taskId || /^(trial|lesson|simulate)-/.test(c.taskId))
    throw Error("not-production");
  return digest(JSON.stringify([c.record,c.product,c.task,c.version,c.revision]));
}
export function queueQuestion(root:string,caseId:string){
  const key=webQuestionKey(loadCase(root,caseId));
  const dir=path.join(webDirectory(root),"questions");
  const file=path.join(dir,key+".json");
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if(fs.existsSync(file))return key;
  // Publish a fully-written job once, without replacing a previous dispatch receipt.
  const tmp=path.join(dir,randomUUID()+".tmp");
  fs.writeFileSync(tmp,JSON.stringify({key,caseId,phase:"ready",created:Date.now()}),{flag:"wx",mode:0o600});
  try{fs.linkSync(tmp,file);}
  catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;}
  finally{fs.unlinkSync(tmp);}
  return key;
}
