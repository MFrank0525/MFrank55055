import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {EventEmitter} from "node:events";
import {compassRetry,visitCompass,CompassDeferred} from "./shop-study-throttle.mjs";
import {checkResponse,watchCompassAccess,retryAfter} from "./shop-study-signals.mjs";
import {recordFailure} from "./shop-study-collect.mjs";
import {notifyHold,recoverable} from "./shop-study-alert.mjs";

const base=Date.parse("2026-12-20T10:00:00+08:00");
const state={phase:"compass",code:"06",started:base-3600000,at:base};
const sparse={code:state.code,rows:[{cardOrders:1}],gaps:[{reason:"missing-tab"}]};
const limited=()=>checkResponse({code:11001,data:null},200);
const signal=new AbortController().signal;
const temp=fs.mkdtempSync(path.join(os.tmpdir(),"shop-cooldown-"));
const context=new EventEmitter(),guard=watchCompassAccess(context);
context.emit("response",{url:()=>"https://compass.jinritemai.com/shop",status:()=>429,headers:()=>({"retry-after":"180"}),
  request:()=>({resourceType:()=>"document"})});
const deadline=Date.now()+179000;
await assert.rejects(guard(),error=>error.compass&&error.source==="http-429"&&error.retryAfter>=deadline);
assert.equal(retryAfter(new Date(base+180000).toUTCString(),base),base+180000);
assert.equal(retryAfter("invalid",base),0);
assert.throws(()=>checkResponse({code:11001,msg:"需要安全验证"},200),/verification_required/);
assert.throws(()=>checkResponse({code:11001,msg:"操作频繁，请3分钟后重试"},200),e=>e.retryAfter>=deadline);
const mixed=new EventEmitter(),secure=watchCompassAccess(mixed);
mixed.emit("response",{url:()=>"https://compass.jinritemai.com/compass_api/fixture",status:()=>429,
  request:()=>({resourceType:()=>"xhr"}),json:async()=>({msg:"请先完成验证"})});
await assert.rejects(secure(),/verification_required/);

let t=base;
function fixture(){
  const dir=fs.mkdtempSync(path.join(temp,"case-"));
  t=base;
  return {dir,now:()=>t,ready:()=>true,sleep:async ms=>{t+=ms}};
}
try{
  for(const data of [sparse,{code:"06",emptyConfirmed:true,rows:[]}]){
    const opts=fixture();
    let visits=0;
    const read=()=>{
      if(++visits===1)limited();
      assert.equal(t,base+60000);
      assert.equal(compassRetry(opts.dir).retryAt,t);
      return data;
    };
    assert.equal(await visitCompass(state,signal,read,opts),data);
    assert.equal(visits,2);
    assert.equal(compassRetry(opts.dir),undefined);
    assert.equal(await notifyHold(opts.dir,()=>assert.fail()),"none");
  }
  for(const error of [Error("login required"),Error("doudian_verification_required"),Error("timeout"),
      Object.assign(Error("doudian_rate_limited"),{compass:false})]){
    const opts=fixture();
    await assert.rejects(visitCompass(state,signal,()=>{throw error},opts),e=>e===error);
    assert.equal(compassRetry(opts.dir),undefined);
    assert.equal(t,base);
  }
  for(const [second,reason] of [[limited,"doudian_rate_limited"],[()=>checkResponse({msg:"登录失效"},200),"login required"],
      [()=>checkResponse({msg:"安全验证"},200),"doudian_verification_required"],
      [()=>{throw Error("timeout https://example.invalid/secret")},"compass_retry_failed"],
      [()=>({code:"06",unavailable:"missing-orders"}),"compass_retry_failed"]]){
    const opts=fixture();
    let visits=0;
    const read=()=>++visits===1?limited():second();
    await assert.rejects(visitCompass(state,signal,read,opts),error=>{
      assert.ok(error.compassRetry);
      assert.equal(recordFailure(state,error,opts.dir),"hold");
      return true;
    });
    assert.equal(visits,2);
    const text=fs.readFileSync(path.join(opts.dir,"hold"),"utf8"),event=JSON.parse(text);
    assert.ok(!text.includes("secret"));
    assert.equal(event.reason,reason);
    assert.equal(event.compassRetry.retryAt-event.compassRetry.at,60000);
    assert.equal(recoverable(event,state,event.next),true);
    assert.equal(compassRetry(opts.dir),undefined);
    let calls=0;
    const send=async msg=>{assert.match(msg,/06 店.*原店重试一次/s);calls++;return "mock"};
    for(let i=0;i<2;i++)assert.equal(await notifyHold(opts.dir,send),"sent");
    assert.equal(calls,1);
  }

  // A production interruption or restart does not reset the minute.
  const opts=fixture(),abort=new AbortController();
  await assert.rejects(visitCompass(state,abort.signal,limited,{...opts,sleep:async()=>{t+=24000;abort.abort()}}),{name:"AbortError"});
  assert.equal(compassRetry(opts.dir).next,base+60000);
  await assert.rejects(visitCompass({...state,code:"07"},signal,()=>assert.fail(),opts),/invalid compass retry/);
  const waits=[];
  await assert.rejects(visitCompass(state,signal,()=>assert.fail(),{...opts,ready:()=>false,
    sleep:async ms=>{waits.push(ms);t+=waits.length===1?ms-1:ms}}),CompassDeferred);
  assert.deepEqual(waits,[36000,1]);
  assert.equal(t,base+60000);
  assert.equal(compassRetry(opts.dir).retryAt,undefined);
  assert.equal(await visitCompass(state,signal,()=>sparse,opts),sparse);

  const midnight=fixture();
  t=Date.parse("2026-12-20T23:59:45+08:00");
  await assert.rejects(visitCompass(state,signal,limited,midnight),CompassDeferred);
  assert.equal(compassRetry(midnight.dir).retryAt,undefined);
  assert.equal(await visitCompass({...state,at:t},signal,()=>sparse,midnight),sparse);

  const paused=fixture();
  await assert.rejects(visitCompass(state,signal,limited,{...paused,sleep:async ms=>{
    t+=ms;fs.writeFileSync(path.join(paused.dir,"hold"),"{}");
  }}),CompassDeferred);
  assert.equal(compassRetry(paused.dir).retryAt,undefined);

  const longer=fixture();
  const capped=()=>{throw Object.assign(Error("doudian_rate_limited"),{compass:true,retryAfter:base+180000})};
  await assert.rejects(visitCompass(state,signal,capped,longer),CompassDeferred);
  t+=130000;
  assert.equal(await visitCompass(state,signal,()=>sparse,longer),sparse);
  assert.equal(t,base+180000);

  // Simulate termination after persisting the attempt but before the hold is written.
  const interrupted=fixture();
  await assert.rejects(visitCompass(state,signal,limited,interrupted),/rate_limited/);
  await assert.rejects(visitCompass(state,signal,()=>assert.fail(),interrupted),/compass_retry_interrupted/);
  assert.equal(compassRetry(interrupted.dir).retryAt,base+60000);
  console.log("Compass minute, restart, verification, one retry and Feishu delivery passed");
}finally{fs.rmSync(temp,{recursive:true,force:true})}
