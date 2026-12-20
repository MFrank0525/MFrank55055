import {digest} from "../dist/src/autolist/scene-learning.js";
import {day} from "../dist/src/autolist/shop-study-rules.js";
import {screened} from "./commerce-forward-rules.mjs";
import {productionOrigin} from "./commerce-lineage.mjs";
import {fullReadout} from "./commerce-training-rules.mjs";

export const queueFile="training/forward/queue.json";
const valid=key=>typeof key==="string"&&/^[a-f0-9]{64}$/.test(key);
const hash=x=>digest(JSON.stringify(x));
// The latest pointer alone can skip reviewed versions during a long trial.
// Reconcile receipts, not predictions. A queue entry never confers clearance.
export function refreshQueue(io,trial,live){
  const now=io.now(),known=new Map(),items=[];
  const stored=io.read(queueFile)?.items??[];
  const latest=io.read("training/latest-teacher.json");
  for(const note of [...stored,...(io.receipts?.()??[]),latest]){
    if(!valid(note?.key)||note.key===trial?.key||note.key===live?.key)continue;
    const key=note.key;
    if(io.read("training/forward/decisions/"+key+".json"))continue;
    const old=known.get(key);
    if(old?.receipt&&note.receipt&&old.receipt!==note.receipt)throw Error("Different teacher receipts");
    if(!old||note.receipt)known.set(key,note);
  }
  const archived=[];
  for(const [key,note] of known){
    const teacher=io.read("training/teacher/"+key+".json");
    if(!teacher||teacher.result?.key!==key||!Number.isSafeInteger(teacher.at)||teacher.at>now||
        note.receipt!==undefined&&hash(teacher)!==note.receipt)throw Error("Unverified answer");
    const run=io.read("training/history/"+key+".json");
    if(!run||run.key!==key||!Number.isSafeInteger(run.finished)||teacher.at<run.finished)throw Error("Unverified candidate");
    const expires=run.finished+14*day;
    const reason=!run.checks?.qualified?"failed-screen":run.readout!==fullReadout?"insufficient-contrast":
      !screened(run,teacher).length?"not-supported":
      now>expires||productionOrigin(run)!==(live?.key??null)?"expired":null;
    const entry={key,at:teacher.at,expires,receipt:hash(teacher)};
    if(reason)archived.push({...entry,reason});
    else items.push(entry);
  }
  const order=(a,b)=>a.at-b.at||a.key.localeCompare(b.key);
  let last;
  for(const record of archived.sort(order)){
    last={key:record.key,reason:record.reason,at:now,receivedAt:record.at,expires:record.expires};
    io.write("training/forward/decisions/"+record.key+".json",last);
  }
  return {items:items.sort(order),last};
}
