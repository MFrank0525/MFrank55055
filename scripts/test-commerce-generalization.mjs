import assert from "node:assert/strict";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {unseenScore,pairedReview,declines} from "./commerce-progress.mjs";

const sample=i=>({id:String(100+i),product:"同系列不同商品"+i,image:digest("image"+i),
  qualityKey:digest("proof"+i),group:digest("group"+i),y:[0,0,0,1,0,0,0]});
const prior=[{data:{train:[sample(1)],holdout:[sample(2),sample(3)]},report:{predictions:[sample(2).y,sample(3).y]}}];
const rows=[sample(1),sample(2),{...sample(3),image:digest("new")},{...sample(4),id:sample(2).id},
  {...sample(5),product:" 同系列不同商品 1 "},sample(6),{...sample(7),image:sample(6).image}];
const answers=rows.map(r=>r.y);
const current={data:{holdout:rows},report:{predictions:answers,head:{predictions:answers.map(r=>r.map(()=>0))}}};
const fresh=unseenScore(prior,current);
assert.equal(fresh.n,1);
assert.equal(fresh.before,6);
assert.equal(fresh.after,7);
assert.equal(fresh.groups,1);
assert.equal(fresh.newGroups,1);
const earlier=[...prior,{data:{train:[],holdout:[sample(6)]}}];
assert.equal(unseenScore(earlier,current),null);
const same=pairedReview(prior[0],current);
assert.equal(same.n,1);
assert.equal(same.total,7);
assert.equal(same.classes.setting.groups[0].count,1);
assert.equal(pairedReview(prior[0],{data:{holdout:[{...sample(2),code:"another-shop"}]},report:{predictions:[sample(2).y]}}),null);
const slipped=structuredClone(prior[0]);
slipped.report.predictions[0][3]=0;
assert.deepEqual(declines(pairedReview(prior[0],slipped)),["setting"]);
assert.deepEqual(declines(pairedReview(slipped,prior[0])),[]);
assert.deepEqual(declines(null),[]);
console.log("Unseen product identities, repeated covers and matched class comparisons passed");
