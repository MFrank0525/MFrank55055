import "./test-shop-study-traffic.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {digest,saveCase} from "../dist/src/autolist/scene-learning.js";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {day,week} from "../dist/src/autolist/shop-study-rules.js";
import {publishTargetKey} from "../dist/src/autolist/publish-identity.js";
import {compareCovers,mainShop} from "../dist/src/autolist/scene-compass.js";
import {snapshotPath} from "./shop-study-collect.mjs";
import {reviewFile,reviewLabel} from "./shop-study-quality.mjs";
import {secondFile} from "./shop-study-second.mjs";
import {marketEvidence,marketLines} from "./commerce-market.mjs";
import {comparisonLines,marketComparisons,inspectPair,summarizePairs} from "./commerce-market-comparison.mjs";

const at=Date.parse("2026-01-16T04:00:00Z"),code="01",shop="1",id="3000000000000000123",cover="imageA";
const row={id,shop,name:"样本商品",img:"https://static.ecombdimg.com/"+cover};
const catalog={code,shop,at,rows:[row]};
const signal={id,cover,cardOrders:2,naturalSearchOrders:1,searchOrders:1};
const report={code,shop,at:at+1,...week(at),rows:[signal]};
const study={style:"简洁图形",layout:"左文右图",setting:"户外",cue:"环境呼应",scene:"公园",
  readable:true,headline:"样本标题",subtitle:"",points:[]};
const lesson={image:digest("image A"),study};
const lines=[{text:study.headline,x:0.6,y:0.1,w:0.3,h:0.15,p:1}];
const first={...reviewLabel(lesson,lines),observations:1};
assert.equal(first.reason,"layout-conflict");
const second={first:first.key,status:"unconfirmed",answer:{clear:true,headline:study.headline}};
const catalogKey=snapshotPath("catalog",code,at),reportKey=snapshotPath("compass",code,at);
const review=reviewFile(lesson),again=secondFile(first.key);
const input={"sequence.json":{code,phase:"learn",started:at-10,at,completed:[]},[catalogKey]:catalog,
  [reportKey]:report,["lessons/"+digest(cover)+".json"]:lesson,["vision/"+lesson.image+".json"]:lesson,
  [review]:first,[again]:second};
const calculate=(edits={},extra={})=>{
  const data={...input,...edits};
  return marketEvidence({get:k=>data[k],verify:h=>h===lesson.image,compare:()=>summarizePairs([],1),now:at+10,...extra});
};
const result=calculate();
assert.deepEqual(result.totals.paid,{links:1,orders:2,matched:1,verified:0,partial:1,headline:0,layout:1,other:0});
assert.equal(result.totals.naturalSearch.orders,1);
assert.equal(result.materials[0].role,"recognition-only");
assert.equal(result.materials[0].headline,study.headline);
for(const k of ["layout","scene","study","y","points","setting"])assert.ok(!(k in result.materials[0]));
assert.doesNotMatch(marketLines(result).join("\n"),/样本商品|样本标题|3000000000000000123/);
assert.equal(result.observations.length,1);
const observe=patch=>calculate({[reportKey]:{...report,rows:[{...signal,...patch}]}}).observations[0];
const legacy=observe({naturalSearchClicks:0,searchClicks:0,cardShow:23,cardClicks:0});
assert.equal(legacy.listing,digest(id));
assert.equal(legacy.cardOrders,2);
assert.equal(legacy.naturalSearchOrders,1);
assert.equal(legacy.naturalSearchClicks,null);
assert.equal(legacy.cardClicks,0);
assert.equal(legacy.ctr,null);
assert.equal(legacy.adCost,null);
assert.equal(legacy.naturalOrders,null);
assert.equal(observe({adCost:0,naturalOrders:0}).adCost,0);
assert.ok(legacy.issues.includes("card-zero-with-orders"));
assert.ok(legacy.issues.includes("search-zero-with-orders"));
assert.equal(observe({searchClicks:8,naturalSearchClicks:8}).naturalSearchClicks,null);
const known=observe({naturalSearchClicks:4,searchClicks:4,clickEvidence:"verified",cardClicks:10,cardShow:100});
assert.equal(known.naturalSearchClicks,4);
assert.equal(known.ctr,0.1);
assert.equal(known.conversion,undefined);
assert.equal(known.cover,"layout");
assert.equal(known.headlineOnly,true);
assert.equal(observe({cardShow:4,cardClicks:8}).ctr,null);
assert.equal(observe({cover:"changed"}).cover,"unmatched");
assert.equal(observe({naturalSearchOrders:0}).naturalSearchOrders,0);
assert.equal(observe({naturalSearchOrders:undefined}).naturalSearchOrders,null);
assert.equal(observe({naturalSearchClicks:0,searchClicks:0,clickEvidence:"verified",naturalSearchOrders:0,searchOrders:0}).naturalSearchClicks,0);
assert.doesNotMatch(JSON.stringify(result.observations),/样本商品|样本标题|3000000000000000123|imageA/);
assert.match(marketLines(result).join("\n"),/自然搜索点击次数/);
const approved=reviewLabel(lesson,[{...lines[0],x:0.02}]);
assert.equal(calculate({[review]:approved}).totals.paid.verified,1);
assert.equal(calculate({[review]:approved}).materials.length,0);
for(const patch of [{[again]:undefined},{[again]:{...second,first:"other"}},{[again]:{...second,answer:{clear:true,headline:"矛盾"}}},
  {[review]:{...first,reason:"headline-unconfirmed"}},{[review]:{...first,title:null}},
  {[review]:{...first,key:"different"}},{[review]:{...first,version:"other"}},
  {[review]:{...first,title:{...first.title,confidence:0.1}}},
  {["vision/"+lesson.image+".json"]:{...lesson,study:{...study,scene:"改动"}}},
  {[reportKey]:{...report,rows:[{...signal,cover:"other"}]}}]){
  const check=calculate(patch);
  assert.equal(check.materials.length,0);
  assert.equal(check.totals.paid.verified,0);
}
const denied=calculate({[review]:{...first,reason:"headline-unconfirmed"}});
assert.equal(denied.totals.naturalSearch.headline,1);
assert.equal(calculate({},{verify:()=>false}).materials.length,0);
assert.equal(calculate({},{now:at+15*day}).shops[0].status,"unverified");
assert.equal(calculate({[reportKey]:undefined}).shops[0].status,"pending");
assert.equal(calculate({[reportKey]:{...report,rows:[],emptyConfirmed:true}}).totals.paid.links,0);
assert.equal(calculate({[reportKey]:{...report,rows:[{...signal,naturalSearchOrders:null}]}}).totals.naturalSearch.links,0);
for(const patch of [{code:"02"},{shop:"2"},{to:"2026-01-04"},{rows:[signal,signal]},{rows:[{...signal,naturalSearchOrders:3}]}]){
  const bad=calculate({[reportKey]:{...report,...patch}});
  assert.equal(bad.shops[0].status,"unverified");
  assert.equal(bad.totals.paid.links,0);
  assert.deepEqual(bad.observations,[]);
}
const id2="3000000000000000124";
const duplicated=calculate({[catalogKey]:{...catalog,rows:[row,{...row,id:id2}]},
  [reportKey]:{...report,rows:[{...signal,naturalSearchOrders:0},{...signal,id:id2}]}});
assert.equal(duplicated.totals.paid.links,2);
assert.equal(duplicated.materials.length,1);
assert.equal(duplicated.observations.length,2);
assert.equal(duplicated.materials[0].id,id2);

// Feed the same sealed archive format as a real production comparison. A rolling
// positive-order extract alone cannot instantiate these weekly control records.
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"commerce-market-"));
try{
  const base={listing:id,title:"测试",impressions:2000,clicks:100,orders:10,buyers:10,ctr:0.05,conversion:0.1,paid:10000,refund:0,spend:0};
  const a={summary:{shop:"11",from:"2025-01-01",to:"2025-01-07"},rows:[base]};
  const b={summary:{shop:"11",from:"2025-01-08",to:"2025-01-14"},
    rows:[{...base,clicks:200,orders:24,buyers:24,ctr:0.1,conversion:0.12,paid:24000}]};
  function save({summary,rows},patch={}){
    const {from,to}=summary;
    const {listing,clicks,orders,paid}=rows[0];
    const receipt={shopName:mainShop.watermarkText,from,to,count:rows.length,cardGmvFen:paid,anchor:{listing,clicks,orders}};
    const data={sha:digest(from),receipt,summary:{...summary,count:rows.length,cardGmvFen:paid,orders,paidFen:paid,
      refundFen:0,reportedSpendFen:0,missingSpend:rows.length-1,missingTraffic:rows.filter(x=>x.impressions===null).length},
      rows:rows.map(r=>({...r,gmv:r.paid})),...patch};
    const key=digest(JSON.stringify(data));
    atomicWriteJson(path.join(dir,"compass",key+".json"),data);
    return key;
  }
  const caseId=saveCase(dir,{batch:"demo",record:"record",taskId:"case",selected:["s"]});
  const slots=Array.from({length:20},(_,i)=>({slot:i+1,round:Math.floor(i/4)+1,
    shop:"11",imageDigest:digest("slot"+i)}));
  const set=digest(JSON.stringify([caseId,slots]));
  const evidence={caseId,records:slots.map(slot=>({...slot,id:"s"})),recordedAt:"2024-12-29T00:00:00Z"};
  atomicWriteJson(path.join(dir,"images",set+".json"),{...evidence,checksum:digest(JSON.stringify(evidence))});
  const old={listing:id,week:save(a),priceFen:1000,stableCover:true,controls:"same",verifiedAt:"2025-01-15",imageDigest:digest("old")};
  let overview=marketComparisons(dir);
  assert.equal(overview.weekly[0].stats.positive,1);
  assert.equal(overview.weekly[0].stats.eligible,1);
  assert.equal(overview.weekly[0].records[0].adjacent,"missing-week");
  assert.equal(overview.weekly[0].records[0].publication,"unmatched");
  assert.equal(overview.weekly[0].records[0].conversion,0.1);
  assert.equal(overview.weekly[0].stats.eligibleBoth,0);
  assert.equal(overview.weekly[0].stats.awaitingControls,0);
  assert.equal(overview.weekly[0].records[0].listing,digest(id));
  assert.doesNotMatch(JSON.stringify(overview.weekly),/测试|3000000000000000123/);
  assert.match(comparisonLines(overview).join("\n"),/缺相邻前周/);
  const next={...old,week:save(b),imageDigest:slots[0].imageDigest,set,slot:1};
  assert.equal(marketComparisons(dir).pairs.length,0);
  compareCovers(dir,{old,next});
  overview=marketComparisons(dir);
  assert.equal(overview.win,0,"a case and a shot alone cannot prove verified publication");
  assert.equal(overview.unverified,1);
  assert.equal(overview.weekly[0].records[0].adjacent,"same-listing");
  assert.equal(overview.weekly[0].records[0].priorEligible,true);
  assert.equal(overview.weekly[0].stats.eligibleBoth,1);
  assert.equal(overview.weekly[0].stats.awaitingControls,0);
  const targetIdentity={batchFingerprint:"demo",recordId:"record",taskId:"case",shopCode:"11",watermarkNo:1};
  const productFolder="shop11";
  const published={version:1,batchFingerprint:"demo",recordId:"record",createdAt:"2025-01-01T00:00:00Z",
    task:{taskId:"case",status:"done",publishArtifact:{simulated:false},feishuProductRecord:{recordId:"record"},
      scenePlanArtifact:{caseId},titleSheetArtifact:{generatedFiles:[{title:"测试",distributedTo:productFolder}]},
      mainImageArtifact:{sceneImageSet:set,simulated:false,generatedFiles:slots.map(s=>({productFolder:s.slot===1?productFolder:"other",
        promptIndex:s.round,publishImageDigest:s.imageDigest}))}},
    manifestEntries:[{targetIdentity,productFolder,watermarkNo:1,targetKey:publishTargetKey(targetIdentity),
      status:"published",finalVerifyStatus:"publish_signal_confirmed"}]};
  const proof=path.join(dir,"completed-products","demo","record.json");
  atomicWriteJson(proof,published);
  const verified=marketComparisons(dir);
  assert.equal(verified.weekly[0].records[0].publication,"pending-cover");
  assert.equal(verified.weekly[0].records[0].comparison,"win");
  assert.equal(verified.weekly[0].stats.awaitingControls,0);
  assert.equal(verified.weeks,2);
  assert.equal(verified.win,1);
  assert.equal(verified.pairs[0].after.orders,24);
  assert.equal(verified.pairs[0].after.ordersPerClick,0.12);
  assert.equal(verified.pairs[0].after.ordersPerExposure,0.012);
  assert.match(comparisonLines(verified).join("\n"),/每千名曝光者下单 12.00 单/);
  assert.match(comparisonLines(verified).join("\n"),/2000 人曝光、200 人点击、24 人成交、24 单/);
  assert.equal(summarizePairs([...verified.pairs,...verified.pairs],2).overlap,1);
  for(const patch of [{controls:"changed"},{priceFen:1100},{stableCover:false},{listing:id2},{imageDigest:old.imageDigest}])
    assert.throws(()=>inspectPair(old,{...next,...patch},a,b));
  for(const patch of [{shop:"02"},{from:"2025-01-07"},{to:"2025-01-12"}])
    assert.throws(()=>inspectPair(old,next,a,{...b,summary:{...b.summary,...patch}}));
  for(const patch of [{impressions:800},{orders:null},{orders:12},{refund:null},{clicks:2100},{spend:null}])
    assert.equal(inspectPair(old,next,a,{...b,rows:[{...b.rows[0],...patch}]}).result,"insufficient");
  assert.equal(inspectPair(old,next,a,{...b,rows:[{...b.rows[0],spend:500}]}).result,"mixed");
  const duplicate=path.join(dir,"completed-products","demo","duplicate.json");
  atomicWriteJson(duplicate,published);
  const ambiguous=marketComparisons(dir);
  assert.equal(ambiguous.weekly[0].stats.ambiguous,1);
  assert.equal(ambiguous.win,0);
  assert.equal(ambiguous.unverified,1);
  fs.unlinkSync(duplicate);
  assert.equal(marketComparisons(dir).win,1);
  const blank={listing:id2,title:"另一个商品",impressions:null,orders:null,clicks:null,buyers:null,paid:null,refund:null,spend:null};
  const none={...blank,listing:"3000000000000000125",impressions:40,clicks:8,buyers:0,orders:0,paid:0,refund:0};
  save({summary:{...a.summary,from:"2025-01-15",to:"2025-01-21"},rows:[base,blank,none]});
  const latest=marketComparisons(dir).weekly[0];
  assert.equal(latest.stats.unknown,1);
  assert.equal(latest.stats.zero,1);
  assert.equal(latest.stats.positive,1);
  assert.equal(latest.stats.missingSpend,2);
  assert.equal(latest.stats.missingTraffic,1);
  assert.equal(latest.records[1].conversion,null);
  assert.equal(latest.records[2].conversion,0);
  assert.equal(latest.records[2].ctr,0.2);
  assert.equal(latest.records[2].eligible,false);
  assert.equal(latest.records[2].adjacent,"missing-listing");
  assert.equal(latest.records[0].comparison,null);
  assert.equal(latest.stats.awaitingControls,1);
  assert.ok(latest.records[0].issues.includes("missing-cover-controls"));
  const conflict=save({summary:{...a.summary,from:"2025-01-15",to:"2025-01-21"},rows:[{...base,title:"不同标题"}]});
  assert.throws(()=>marketComparisons(dir),/Duplicate weekly receipt/);
  fs.unlinkSync(path.join(dir,"compass",conflict+".json"));
  const noProof=save({summary:{...a.summary,from:"2025-01-22",to:"2025-01-28"},rows:[base]},{receipt:undefined});
  assert.throws(()=>marketComparisons(dir),/receipt/);
  fs.unlinkSync(path.join(dir,"compass",noProof+".json"));
  // Ignore manipulated stored ratios. An archive checksum mismatch blocks the whole comparison.
  assert.equal(inspectPair(old,next,a,{...b,rows:[{...base,ctr:1,conversion:1}]}).result,"mixed");
  atomicWriteJson(path.join(dir,"compass",next.week+".json"),a);
  assert.throws(()=>marketComparisons(dir),/checksum/);
  const limited=calculate({},{compare:()=>marketComparisons(dir)});
  assert.equal(limited.comparison,null);
  assert.equal(limited.materials.length,1);
}finally{fs.rmSync(dir,{recursive:true,force:true})}
console.log("Market evidence, OCR field isolation and controlled-week checks passed");
