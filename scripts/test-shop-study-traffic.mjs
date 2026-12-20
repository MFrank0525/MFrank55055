import assert from "node:assert/strict";
import {channelCheckpoint} from "./shop-study-recovery.mjs";
import {trafficResult,trafficMetrics,trafficTables} from "./shop-study-traffic.mjs";

const headers=["按流量渠道","商品曝光次数","其他列","商品点击次数","成交金额","商品成交订单数","退款金额"];
const rows=[{depth:0,cells:["商品卡总体","1,000","0","25","¥90","5","¥0"]},
  {depth:1,cells:["搜索","992","0","19\n环比 +20%","¥60","3","¥0"]},
  {depth:0,cells:["短视频","250","0","40","¥120","7","¥0"]},
  {depth:1,cells:["搜索","211","0","39","¥100","6","¥0"]}];
const table={headers,rows};
const extract=(edits={},natural=true)=>trafficMetrics([],[{...table,...edits}],5,natural);
const organic=extract();
assert.equal(organic.searchOrders,3);
assert.equal(organic.searchClicks,19);
assert.equal(organic.naturalSearchClicks,19);
assert.equal(organic.naturalSearchOrders,3);
assert.equal(organic.clickEvidence,"verified");
assert.equal(extract({},false).naturalSearchClicks,null);
assert.equal(extract({},false).naturalSearchOrders,null);
const rename=(from,to)=>headers.map(s=>s===from?to:s);
for(const change of [rename("商品点击次数","商品点击人数"),rename("其他列","商品点击次数"),rename("商品点击次数","直播商品点击次数")]){
  const unknown=extract({headers:change});
  assert.equal(unknown.searchClicks,null);
  assert.equal(unknown.naturalSearchClicks,null);
  assert.equal(unknown.searchOrders,3);
  assert.equal(unknown.clickEvidence,"missing");
}
for(const change of [rename("商品成交订单数","商品成交金额"),rename("其他列","商品成交订单数"),[]])
  assert.equal(extract({headers:change}),null);
assert.equal(trafficMetrics([], [table,table],5,true),null);
assert.equal(extract({rows:[...rows.slice(0,2),rows[0]]}),null);
assert.equal(extract({rows:[rows[0],{...rows[1],cells:rows[1].cells.slice(1)}]}),null);
assert.throws(()=>trafficMetrics([],[table],4,true),/card total mismatch/);
const withClicks=(value,orders="3")=>extract({rows:[rows[0],{depth:1,cells:["搜索","10","0",value,"¥60",orders,"¥0"]}]});
for(const value of ["-","","空","--","2.0","0.6%","50万","9,9","99999999999999999999999"]){
  assert.equal(withClicks(value).searchClicks,null);
  assert.equal(withClicks(value).clickEvidence,"missing");
}
assert.equal(withClicks("0").searchClicks,null);
assert.equal(withClicks("0").clickEvidence,"zero-with-orders");
assert.equal(withClicks("0","0").searchClicks,0);
assert.equal(withClicks("0","0").clickEvidence,"verified");
assert.equal(withClicks("1,250").searchClicks,1250);
assert.equal(withClicks("20","-").naturalSearchOrders,null);
assert.equal(trafficMetrics([table],[table],5,true).nonAdPeriodOrders,null);
const cell=(innerText,depth)=>({innerText,colSpan:1,rowSpan:1,querySelector:()=>({className:"indent-level-"+depth})});
const head={rows:[{cells:headers.map(s=>cell(s))}]};
const simulated=(tHead,otherHeaders=[])=>{
  const table={tHead,closest:()=>({querySelectorAll:()=>otherHeaders})};
  const nodes=rows.map(({depth,cells})=>({closest:()=>table,cells:cells.map(s=>cell(s,depth))}));
  return trafficTables({locator:()=>({evaluateAll:read=>read(nodes)})});
};
assert.deepEqual(await simulated(head),[table]);
assert.deepEqual(await simulated(null,[head]),[table]);
assert.equal(trafficMetrics([],await simulated(null,[head,head]),5,true),null);
assert.equal(trafficMetrics([],await simulated(null,[]),5,true),null);
head.rows[0].cells[2].colSpan=2;
assert.equal(trafficMetrics([],await simulated(head),5,true),null);
const key={shop:"demo",from:"2026-12-01",to:"2026-12-07",id:"demo",cover:"cover",cardOrders:5};
for(const invalid of [{headers:[],rows},{headers,rows:[{...rows[0],cells:rows[0].cells.map((v,i)=>i===5?"-":v)},rows[1]]}]){
  const unavailable=await channelCheckpoint(key,null,()=>trafficResult([],[invalid],5,true));
  assert.equal(unavailable.metrics.searchClicks,null);
  assert.equal(unavailable.metrics.naturalSearchOrders,null);
  assert.equal(unavailable.metrics.clickEvidence,"missing");
  const replay=await channelCheckpoint(key,unavailable,()=>assert.fail("unverified fields must not cause repeated visits"));
  assert.equal(replay,unavailable);
}
assert.deepEqual(trafficResult([],[],5,true),{unavailable:"no-breakdown"});
assert.throws(()=>trafficResult([],[table],4,true),/card total mismatch/);
console.log("Shop traffic table identity and missing denominator checks passed");
