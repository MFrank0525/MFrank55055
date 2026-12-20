import {digest} from "../dist/src/autolist/scene-learning.js";
import {modelPolicy} from "../dist/src/autolist/shop-study-benefit.js";
import {load} from "./shop-study-collect.mjs";
import {currentUse} from "./commerce-deployment.mjs";
import {fullReadout} from "./commerce-training-rules.mjs";
import {screened,certificate} from "./commerce-forward-rules.mjs";
import {receiptPath,retainedCourse as course,verifyReceipt} from "./commerce-teacher.mjs";

const hash=x=>digest(JSON.stringify(x));
const key=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
export const proofPath=id=>"training/forward/proofs/"+id+".json";

// Both the parent for training and the producer of offline votes use this same authority.
export function liveUse(now=Date.now(),read=load,fetchCourse=course){
  const use=read("training/clearance.json");
  if(!currentUse(use,now)||use.policy!==modelPolicy||![use.key,use.adapter,use.proof,use.teacher].every(key))return;
  const proof=read(proofPath(use.proof)),teacher=read(receiptPath(use.key));
  if(!proof||!teacher||hash(proof)!==use.proof||hash(teacher)!==use.teacher)throw Error("Missing independent evidence");
  const {run,exam}=fetchCourse(use.key);
  verifyReceipt(exam,teacher);
  if((run.readout===fullReadout)!==(proof.trial.readout===fullReadout))throw Error("Readout clearance mismatch");
  if(run.adapter!==use.adapter||!use.allowed.every(k=>screened(run,teacher).includes(k)))throw Error("Unsupported fields");
  const rebuilt=certificate(proof,teacher);
  if(!rebuilt||hash(rebuilt)!==hash(use))throw Error("Invalid clearance");
  return use;
}
export function authorized(enabled,use){
  return !!enabled?.enabled&&!!use&&enabled.policy===modelPolicy&&enabled.key===use.key&&
    enabled.adapter===use.adapter&&enabled.approvedAt===use.at&&enabled.clearance===hash(use)&&
    Array.isArray(enabled.allowed)&&enabled.allowed.length>0&&enabled.allowed.every(k=>use.allowed.includes(k));
}
