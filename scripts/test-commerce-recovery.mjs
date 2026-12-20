import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {accessIssue,checkResponse,watchCompassAccess} from "./shop-study-signals.mjs";
import {missingListEvidence,emptyCard} from "./shop-study-compass.mjs";
import {pendingReport,isPending,planRecheck,visitFor,channelCheckpoint,nextFailure,retryDelay} from "./shop-study-recovery.mjs";
import {matched} from "./commerce-report.mjs";
import {platformStop} from "./shop-study-collect.mjs";
import {runStep} from "./shop-study-worker.mjs";
import {render} from "./shop-study-report.mjs";
const shop={watermarkText:"测试店"},w={from:"2026-12-13",to:"2026-12-19"};
const bare="测试店\n2026/12/13 - 2026/12/19";
assert.deepEqual(missingListEvidence(bare,shop,w,false),[]);
assert.deepEqual(missingListEvidence(bare,shop,w),["orders"]);
assert.deepEqual(missingListEvidence(bare.replace("测试店","其他"),shop,w,false),["shop"]);
const valid="测试店\n2026/12/13 - 2026/12/19\n成交订单数";
assert.deepEqual(missingListEvidence(valid,shop,w),[]);
const query=new URL("https://fixture.test/?content_type=4&sale_type=1&terminal_type=0&begin_date=2026/12/13+00:00:00&end_date=2026/12/19+00:00:00");
const empty={data:[],page_result:{page_no:1,total:0}},body=bare+"\n暂无数据";
assert.ok(emptyCard(query,empty,body,shop,w));
checkResponse(empty,200);
assert.equal(platformStop(Error("doudian_rate_limited")),true);
assert.equal(platformStop(Error("login required")),true);
assert.equal(platformStop(Error("missing data")),false);
assert.equal(platformStop(Error("compass_permission_denied")),true);
// An ambiguous code proves neither throttling nor a genuine zero.
for(const payload of [{code:11001,data:null},{code:"11001",msg:"暂无数据"},
  {code:11001,msg:"数据不足，无法计算该指标"},{status_code:11001,msg:"缺少有效订单"},
  {code:0,base_resp:{status_code:"11001",status_message:"暂无可展示的频率数据"}}]){
  assert.equal(accessIssue(payload,200),undefined);
  assert.throws(()=>checkResponse(payload,200),{message:"compass unavailable 11001"});
  assert.ok(!emptyCard(query,{...empty,...payload},body,shop,w));
}
for(const msg of ["无权限","该商品的查看权限不足","无权查看该数据","访问受限","没有权限查看商品频率","Permission denied"]){
  assert.throws(()=>checkResponse({code:11001,msg},200),{message:"compass_permission_denied",source:"compass-permission"});
}
for(const [value,status] of [[{},403],[{code:403},200],[{base_resp:{status_code:403}},200]])
  assert.throws(()=>checkResponse(value,status),{message:"compass_permission_denied"});
for(const value of [{code:429},{status_code:"429"},{base_resp:{status_code:429}},
  {msg:"请求过于频繁"},{message:"操作频率过高"},{msg:"请求次数已达上限"},{msg:"too many requests"}])
  assert.throws(()=>checkResponse(value,200),/rate_limited/);
assert.throws(()=>checkResponse({code:11001,msg:"",message:"请求频繁"},200),{source:"compass-11001"});
assert.throws(()=>checkResponse({code:11001,msg:"请求频繁",base_resp:{status_message:"请先登录"}},200),/login required/);
assert.throws(()=>checkResponse({code:11001,msg:"请求频繁",base_resp:{status_message:"请完成安全验证"}},200),/verification_required/);
assert.throws(()=>checkResponse({code:5001,data:null},200),/unavailable 5001/);
const context=new EventEmitter(),guard=watchCompassAccess(context);
const response=(json,host="compass.jinritemai.com")=>({json,status:()=>200,request:()=>({resourceType:()=>"xhr"}),
  url:()=>"https://"+host+"/compass_api/shop/product/fixture"});
context.emit("response",response(async()=>({code:11001}),"compass.jinritemai.com.invalid"));
context.emit("response",response(async()=>({data:{name:"请求频繁"},code:0})));
context.emit("response",response(async()=>({code:11001,msg:"数据不足"})));
await guard();
let finish;
context.emit("response",response(()=>new Promise(resolve=>{finish=resolve})));
const blocked=guard();
finish({code:11001,data:null,msg:"请求过于频繁，请稍后再试"});
await assert.rejects(blocked,{message:"doudian_rate_limited",source:"compass-11001",scope:"other-compass"});
const sale=new EventEmitter(),checkSale=watchCompassAccess(sale);
sale.emit("response",{...response(async()=>({code:11001,data:null,msg:"访问频繁"})),
  url:()=>"https://compass.jinritemai.com/compass_api/shop/product/product/product_list?content_type=4"});
await assert.rejects(checkSale,{message:"doudian_rate_limited",scope:"product-card-list"});
context.emit("response",response(async()=>({code:0})));
context.emit("response",response(async()=>({code:11001})));
await assert.rejects(guard(),{message:"doudian_rate_limited",source:"compass-11001"});
for(const [msg,expected] of [["需要验证",/verification_required/],["未登录",/login required/],["无权限",/compass_permission_denied/]]){
  const ctx=new EventEmitter(),check=watchCompassAccess(ctx);
  ctx.emit("response",response(async()=>({code:7,msg})));
  await assert.rejects(check(),expected);
}
assert.throws(()=>checkResponse({msg:"操作频繁"},200),/rate_limited/);
assert.throws(()=>checkResponse({msg:"请先登录"},200),/login/);
assert.throws(()=>checkResponse({msg:"请完成安全验证"},200),/verification/);
assert.throws(()=>checkResponse({},429),/rate_limited/);
for(const bad of [{},{...empty,code:429},{...empty,data:null},{...empty,data:[{}]},{...empty,page_result:{page_no:1,total:30}}])
  assert.ok(!emptyCard(query,bad,body,shop,w));
for(const bad of [bare,body+"\n无权限",body.replace("测试店","其他")])assert.ok(!emptyCard(query,empty,bad,shop,w));
assert.throws(()=>emptyCard(query,empty,body,shop,{...w,to:w.from}));
assert.deepEqual(missingListEvidence(valid.replace("测试店","测试店B"),shop,w),["shop"]);
assert.deepEqual(missingListEvidence(valid.replace("19","18"),shop,w),["end"]);
assert.deepEqual(missingListEvidence("测试店",shop,w),["begin","end","orders"]);

const at=Date.parse("2026-12-20T10:00:00+08:00"),code="06";
const catalog={shop:"s",code,at,rows:[{id:"123456789012345678",img:"file",created:at,listed:at,signals:{},rank:1}]};
const unavailable=pendingReport(catalog,at,"missing-orders");
assert.ok(isPending(catalog,unavailable));
assert.ok(!isPending({...catalog,shop:"other"},unavailable));
assert.ok(!isPending({...catalog,at:at+1},unavailable));
assert.throws(()=>pendingReport(catalog,at,"login required"));
assert.equal(unavailable.rows,undefined);
const page=render([{...catalog,compass:null,deferred:true}],()=>undefined,at);
assert.match(page,/仅学习已核实/);
assert.match(page,/罗盘 0\/20/);
const start={at,code,phase:"learn"};
const waiting=planRecheck(start,unavailable,at);
assert.equal(visitFor(waiting,at+3000).phase,"learn");
assert.equal(visitFor(waiting,at+86400000).phase,"learn");
const live=Date.now();
const early=await runStep({...start,at:live,recheck:live+retryDelay},new AbortController().signal,{learn:async()=>0,publish:()=>{}});
assert.equal(early.result,"waiting-compass");
assert.equal(early.next.code,code);
const later=visitFor(waiting,at+retryDelay);
assert.equal(later.code,code);
assert.equal(later.phase,"compass");
const result=await runStep(later,new AbortController().signal,{read:async()=>unavailable});
assert.equal(result.result,"compass-deferred");
assert.equal(result.next.phase,"learn");
assert.equal(result.next.recheck,undefined);
assert.equal(result.next.code,code);
const key={shop:"s",...w,id:"123456789012345678",cover:"photo",cardOrders:4};
let visits=0;
const missing=async()=>{visits++;return {unavailable:"missing-tab"}};
const first=await channelCheckpoint(key,null,missing,at);
assert.equal(first.metrics,undefined);
assert.equal(first.cardOrders,4);
assert.equal(await channelCheckpoint(key,first,missing,at+100),first);
const second=await channelCheckpoint(key,first,missing,at+retryDelay);
assert.equal(await channelCheckpoint(key,second,missing,at+retryDelay*3),second);
assert.equal(visits,2);
const success=async()=>({metrics:{searchOrders:1,naturalSearchOrders:null}});
const saved=await channelCheckpoint(key,first,success,at+retryDelay);
assert.equal(saved.metrics.searchOrders,1);
assert.equal(await channelCheckpoint(key,saved,missing,at+86400000),saved);
assert.equal((await channelCheckpoint({...key,cover:"different"},saved,missing,at)).metrics,undefined);
for(const reason of ["login required","doudian_rate_limited","doudian_verification_required","detail identity mismatch","card total mismatch"])
  await assert.rejects(channelCheckpoint(key,null,async()=>{throw Error(reason)},at),new RegExp(reason));
let prior;
for(let i=0;i<15;i++)prior={...nextFailure(prior,later,at),code,kind:"compass"};
assert.equal(prior.next,at+4*retryDelay);
assert.equal(nextFailure(prior,{...later,code:"07"},at).attempts,1);
const testCase={image:"one",id:"1",product:"common",y:Array(7).fill(1)};
const score=(row,items)=>({data:{key:"test",holdout:row},report:{key:"test",predictions:items}});
const wrong=Array(7).fill(0);
const changed={...testCase,y:wrong};
const before=score([testCase],[wrong]);
const after=score([changed,testCase],[wrong,testCase.y]);
assert.deepEqual(matched([before,after]),{count:1,scores:[0,1]});
assert.equal(matched([before,score([changed],[wrong])]),undefined);
console.log("Report deferral, bounded same-shop retry and channel isolation passed");
await import("./test-compass-cooldown.mjs");
