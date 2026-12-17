import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {digest,saveCase,reviewCase} from "../dist/src/autolist/scene-learning.js";
import {imageDataset} from "../dist/src/autolist/scene-image-training.js";
import {recordSceneImages,readImageSet} from "../dist/src/autolist/scene-feedback-action.js";
import {parseCompass,mainShop,compareCovers,compareWeeks,outcomes} from "../dist/src/autolist/scene-compass.js";
import {decide,readRelease,adapterCandidates} from "../dist/src/autolist/scene-release.js";
import {planningTarget} from "../dist/src/autolist/qwen-scene-planner.js";
import {prepare,advance} from "./scene-rollout.mjs";
import {inputStamp} from "./scene-auto-train.mjs";
import {beats} from "./scene-exam.mjs";

export async function testRollout(root,c,src,slots,report){
  const key=digest("new");
  const id=c.selected[2];
  const caseId=saveCase(root,{...c,challengers:{[id]:{caseId:key,source:"adapter",id:"1"}}});
  const set=recordSceneImages(root,caseId,src,slots,report);
  const listing="3000000000000000001";
  const receipt={shopName:mainShop.watermarkText,from:"2025-01-01",to:"2025-01-07",count:1,
    cardGmvFen:100000,anchor:{listing,clicks:100,orders:10}};
  const fields=["统计周期","商品名称","商品编码","载体","终端类型","品类","自营/合作","成交金额","用户支付金额","成交订单数","投放消耗（店铺被投）","退款金额（支付时间）","商品曝光人数","商品点击人数","成交人数"];
  const line=["2025/01/01-2025/01/07","测试",listing,"商品卡","全部","全部","全部","1000","1000","10","5","0","2000","100","10"];
  const data=parseCompass([fields,line],receipt);
  assert.equal(data.rows[0].listing,listing);
  for(const override of [{shopName:"其他"},{count:2},{cardGmvFen:111},{anchor:{listing:"wrong"}}])
    assert.throws(()=>parseCompass([fields,line],{...receipt,...override}));
  assert.throws(()=>parseCompass([fields,line.map(v=>v==="商品卡"?"直播":v)],receipt));
  const save=s=>{
    const k=digest(JSON.stringify(s));
    atomicWriteJson(path.join(root,"compass",k+".json"),s);
    return k;
  };
  const nextRow={...data.rows[0],clicks:200,buyers:24,ctr:0.1,conversion:0.12,paid:240000};
  assert.equal(compareWeeks(nextRow,data.rows[0]),"loss");
  assert.equal(compareWeeks(data.rows[0],{...nextRow,spend:null}),"insufficient");
  assert.equal(compareWeeks(data.rows[0],{...nextRow,spend:50000}),"mixed");
  assert.equal(compareWeeks(data.rows[0],{...nextRow,conversion:0.08}),"mixed");
  const old={listing,week:save(data),priceFen:10000,controls:"same",verifiedAt:"2025-01-17",stableCover:true,imageDigest:digest("legacy")};
  const next={...old,week:save({summary:{...data.summary,from:"2025-01-08",to:"2025-01-14"},rows:[nextRow]}),
    set,slot:11,imageDigest:slots[10].imageDigest};
  assert.equal(outcomes(root).size,0);
  for(const override of [{priceFen:100},{controls:"other"},{week:old.week},{imageDigest:digest("wrong")},{stableCover:false},
    {slot:12,imageDigest:slots[11].imageDigest}])assert.throws(()=>compareCovers(root,{old,next:{...next,...override}}));
  assert.equal(compareCovers(root,{old,next}).result,"win");
  compareCovers(root,{old,next});
  assert.equal(outcomes(root).size,1);
  const dataSet=imageDataset(root,c.version);
  assert.deepEqual(dataSet.health[key],{products:1,pass:4,total:4,wins:1,losses:0,rejected:false});
  const high={valid:20,qualified:20,total:1800,focus:180,byProduct:[5,5,5,5],sets:4};
  assert.ok(!beats(high,high));
  assert.ok(!beats({...high,sets:0},{...high,total:1500}));
  assert.ok(beats(high,{...high,total:1500}));
  const signal=new AbortController().signal;
  const saveTraining=d=>atomicWriteJson(path.join(root,"image-training","state.json"),{key:d.key,stamp:inputStamp(root),eligibleAdapter:key});
  saveTraining(dataSet);
  await advance(root,signal,async()=>({passed:true,file:"mock"}));
  const state=readRelease(root);
  assert.equal(state.trial,key);
  const record={...src,recordId:c.record};
  const target=planningTarget(record);
  const scenes=c.reviewed.map(r=>r.scene);
  const size=await prepare(root,key,[record],signal,async()=>({after:["home-care","travel-transit","office","sports","city-street"].map(location=>JSON.stringify(scenes.find(s=>s.locationConcept===location)))}));
  assert.ok(size>=2);
  assert.equal(adapterCandidates(root,target).length,1);
  assert.equal(adapterCandidates(root,{...target,revision:"mismatch"}).length,0);
  const h={products:3,pass:12,total:12,wins:2,losses:0,rejected:false};
  decide(state,key,{...h,wins:1});
  assert.equal(state.active,undefined);
  decide(state,key,h);
  assert.equal(state.active,key);
  decide(state,key,{...h,losses:2});
  assert.equal(state.active,undefined);
  reviewCase(root,{caseId,id,verdict:"reject",reason:"用户否决"});
  saveTraining(imageDataset(root,c.version));
  await advance(root,signal,async()=>assert.fail());
  assert.deepEqual(readRelease(root).blocked,[key]);
  assert.equal(adapterCandidates(root,target).length,0);
  const broken=readImageSet(root,set);
  broken.records[10].shop="12";
  atomicWriteJson(path.join(root,"images",set+".json"),broken);
  assert.throws(()=>outcomes(root),/checksum/);
}
