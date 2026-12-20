import assert from "node:assert/strict";
import {SHOP_SPECS} from "../dist/src/autolist/shop-rules.js";
import {checkResponse} from "./shop-study-signals.mjs";
import {revisitCompass} from "./shop-study-revisit.mjs";

const shop=SHOP_SPECS[8];
const origin="https://compass.jinritemai.com";
const list="/shop/commodity/product-list";
const home="/shop",search="/shop/search/traffic-analysis";
const names=new Map([[home,"首页"],[search,"搜索"]]);

// No network or browser. A fresh page owns one recovery attempt.
function fixture(change={}){
  const controller=new AbortController(),clicks=[],waits=[];
  let url=change.url??origin+list;
  let label=change.initial??shop.watermarkText,loading=0;
  const context={pages:()=>change.popup===clicks.length?[q,{...q}]:[q]};
  const q={
    context:()=>context,isClosed:()=>false,url:()=>url,
    evaluate:async()=>({visible:change.captcha===clicks.length,notice:"",body:label}),
    waitForURL:async predicate=>assert.ok(predicate(new URL(url))),
    waitForTimeout:async()=>{if(loading>0)loading--},
    locator:selector=>{
      if(selector==="body")return {innerText:async()=>loading?"加载中":label};
      if(selector.includes("dialog"))return {count:async()=>Number(change.dialog===clicks.length)};
      const menu=selector==='div[class*="menuName-"]';
      const path=menu?home:selector.match(/data-subway-href="([^"]+)"/)?.[1];
      assert.ok(names.has(path),"Unexpected menu");
      const control={
        filter:({visible})=>{assert.equal(visible,true);return control},
        count:async()=>change.ambiguous===path?2:1,
        innerText:async()=>change.wrongLabel===path?"未核实":names.get(path),
        click:async()=>{
          assert.equal(waits.length,clicks.length+1);
          assert.equal(controller.signal.aborted,false);
          clicks.push(path);
          loading=change.pendingReads??0;
          url=origin+(change.redirect??(path===home?change.homeRoute??path:path));
          if(clicks.length===change.mismatch)label=SHOP_SPECS[1].watermarkText;
        }
      };
      if(menu)return {getByText:(text,{exact})=>{
        assert.equal(text,"首页");
        assert.equal(exact,true);
        return control;
      }};
      return control;
    }
  };
  const guard=async()=>{
    if(change.throttleAfter===clicks.length)checkResponse({code:11001,msg:"请求频繁"},200);
    if(change.deniedAfter===clicks.length)checkResponse({code:11001,msg:"无权限"},200);
  };
  const wait=async(tab,step)=>{
    assert.equal(tab,q);
    waits.push(step);
    if(waits.length===change.preempt)controller.abort();
    if(waits.length===change.interrupt)checkResponse({code:401},200);
    if(waits.length===change.shift)label=SHOP_SPECS[0].watermarkText;
    if(waits.length===change.login)label="请重新登录";
  };
  return {clicks,waits,run:()=>revisitCompass(q,shop,controller.signal,guard,wait)};
}

const ok=fixture({pendingReads:2});
assert.equal(await ok.run(),true);
assert.deepEqual(ok.clicks,[home,search]);
assert.equal(ok.waits.length,2);
await assert.rejects(ok.run(),/revisit/);
assert.equal(ok.clicks.length,2);
for(const homeRoute of ["/shop/","/shop/index","/shop/home","/shop/homepage"]){
  const card=fixture({url:origin+"/shop/merchandise-traffic",homeRoute});
  assert.equal(await card.run(),true);
  assert.deepEqual(card.clicks,[home,search]);
}
for(const [input,reason,n] of [
  [{url:origin+".example.org"+list},/revisit/,0],
  [{url:origin+"/login"},/login required/,0],
  [{url:origin+search},/revisit/,0],
  [{url:origin+"/shop/elsewhere"},/revisit/,0],
  [{homeRoute:"/shop/elsewhere"},/revisit/,1],
  [{ambiguous:search},/revisit/,1],
  [{ambiguous:home},/revisit/,0],
  [{wrongLabel:search},/revisit/,1],
  [{redirect:"/shop/elsewhere"},/revisit/,1],
  [{redirect:"/login"},/login required/,1],
  [{pendingReads:60},/revisit/,1],
  [{dialog:0},/revisit/,0],
  [{popup:1},/revisit/,1],
  [{shift:2},/revisit/,1],
  [{login:2},/login required/,1],
  [{initial:"未登录"},/login required/,0],
  [{initial:SHOP_SPECS[0].watermarkText},/revisit/,0],
  [{preempt:2},/abort/i,1],
  [{interrupt:1},/login required/,0],
  ...[0,1,2].flatMap(n=>[
    [{throttleAfter:n},/doudian_rate_limited/,n],
    [{deniedAfter:n},/compass_permission_denied/,n],
    [{captcha:n},/doudian_verification_required/,n],
    ...(n?[ [{mismatch:n},/revisit/,n] ]:[])
  ])
]){
  const sample=fixture(input);
  await assert.rejects(sample.run(),reason);
  assert.equal(sample.clicks.length,n,JSON.stringify(input));
}
console.log("Compass single revisit, guarded readback and production interruption passed");
