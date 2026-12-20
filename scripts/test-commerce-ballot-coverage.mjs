import assert from "node:assert/strict";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {makeExam,judge} from "./commerce-teacher-rules.mjs";
import {fullReadout} from "./commerce-training-rules.mjs";

const products=["防晒","护手霜","牙膏","钙片","关节","眼部","防晒","护手霜","护手霜"];
const train=products.map((product,i)=>({product,image:digest("cover"+i),qualityKey:digest("audit"+i),
  group:digest("group"+(i===7?6:i)),weight:i===8?1:1.8,y:[0,1,2,1,0,1,2]}));
const key=digest("study"),source={key,train,holdout:[{...train[0],image:digest("never")}]};
const trainAnswers=train.map(({image},i)=>({image,prediction:i<6?[1,0,0,0,1,1,3]:[0,1,2,1,0,2,2]}));
function exam(panel,answers=trainAnswers){
  return makeExam({key,adapter:digest("weights"),manifest:digest("archive"),review:"vision-text-v2",
    method:"product-contrast-v3",readout:fullReadout,checks:{allowed:["subtitle"]},
    diagnostics:{panel,trainAnswers:answers}},source);
}
const old=exam("ballot-v3");
assert.ok(old.rows.every(r=>r.truth[5]===r.prediction[5]));
const current=exam("coverage-v4"),unique=current.rows.filter(x=>!x.mirror);
assert.equal(unique.filter(r=>r.truth[5]!==r.prediction[5]).length,2);
assert.equal(unique.length,6);
assert.equal(new Set(unique.map(x=>x.label)).size,6);
assert.equal(new Set(unique.map(x=>x.group)).size,6);
assert.ok(current.rows.some(r=>r.mirror&&r.truth[5]!==r.prediction[5]));
assert.notEqual(current.ticket,old.ticket);
assert.deepEqual(exam("ballot-v3"),old);
assert.deepEqual(exam("coverage-v4",[...trainAnswers].reverse()),current);
const thin=exam("coverage-v4",trainAnswers.slice(0,8));
const marks=judge(thin,JSON.stringify({ticket:thin.ticket,
  votes:thin.rows.map(row=>row.truth.map((y,k)=>y===row.prediction[k]?"T":row.side).join(""))}));
assert.equal(marks.scores.subtitle.wins,1);
assert.ok(!marks.supported.includes("subtitle"));
assert.throws(()=>exam("coverage-v4",[...trainAnswers,{...trainAnswers[0],image:source.holdout[0].image}]));
console.log("Teacher coverage, independent product groups, mirror and historical tickets passed");
