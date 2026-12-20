import assert from "node:assert/strict";
import {SHOP_SPECS} from "../dist/src/autolist/shop-rules.js";
import {pickPrompt} from "./shop-study-window.mjs";
const target=SHOP_SPECS[8],source=SHOP_SPECS[1];
const login="https://fxg.jinritemai.com/login/common";
const listing="https://fxg.jinritemai.com/ffa/g/list";
const chooser="抖店工作台 请选择店铺 子账号 正常营业";
const pick=(text,code,url=login)=>pickPrompt([{url:()=>url,isClosed:()=>false,locator:()=>({innerText:async()=>text})}],false,async()=>({code}));
assert.equal((await pick(chooser)).code,undefined,"Authenticated shop chooser must not wait for another login");
assert.equal((await pick(chooser+" 打开抖店App扫码登录")).code,"login required");
assert.equal((await pick(chooser,undefined,"https://other.jinritemai.com/login")).code,"login required");
for(const code of ["doudian_verification_required","doudian_rate_limited"])assert.equal((await pick(chooser,code)).code,code);

const {restoreTarget}=await import("./shop-study-target.mjs");
function fixture(start="other",options={}){
  let mode=start,checks=0,waits=0;
  const actions=[],steps=options.steps??[];
  const controller=new AbortController();
  const page={
    url:()=>["login","chooser"].includes(mode)?login:mode==="foreign"?"https://example.org/ffa/g/list":listing,
    isClosed:()=>false,
    locator:()=>({innerText:async()=>mode==="chooser"?chooser:mode==="login"?"打开抖店App扫码登录":"",
      first:()=>({isVisible:async()=>mode!=="blank"})}),
    getByText:(label,{exact})=>{
      assert.ok(exact);
      const visible=()=>label==="请选择店铺"?["dialog","chooser"].includes(mode):
        label==="切换组织/店铺"?mode==="menu":label===target.watermarkText?["dialog","chooser"].includes(mode):
        label===source.watermarkText&&mode==="other";
      const locator={filter:()=>locator,count:async()=>visible()?(label===target.watermarkText?(options.cards??1):1):0,
        click:async()=>{
          assert.ok(visible()&&checks>=waits&&waits>actions.length);
          assert.ok(!controller.signal.aborted);
          actions.push(label);
          mode=mode==="other"?"menu":mode==="menu"?"dialog":options.landing??"target";
        }};
      return locator;
    }
  };
  const run=()=>restoreTarget(page,target,controller.signal,{
    wait:async()=>{waits++;if(waits===options.abortAt)controller.abort()},
    guard:async()=>{checks++;if(waits===options.holdAt)throw Error("doudian_verification_required")},
    name:async()=>mode==="target"?target.watermarkText:mode==="unknown"?"其他店铺":source.watermarkText,
    steps,record:step=>assert.equal(steps.at(-1),step)
  });
  return {run,actions,steps,waits:()=>waits};
}
const routed=fixture();
assert.ok(await routed.run());
assert.deepEqual(routed.actions,[source.watermarkText,"切换组织/店铺",target.watermarkText]);
assert.ok(routed.waits()>=5);
const chooserPage=fixture("chooser");
assert.ok(await chooserPage.run());
assert.deepEqual(chooserPage.actions,[target.watermarkText]);
const same=fixture("target");
assert.ok(await same.run());
assert.ok(same.waits()>=2&&!same.actions.length);
for(const mode of ["unknown","blank","foreign","login"]){
  const f=fixture(mode);
  assert.equal(await f.run(),false);
  assert.equal(f.actions.length,0);
}
for(const cards of [0,2]){
  const f=fixture("chooser",{cards});
  assert.equal(await f.run(),false);
  assert.equal(f.actions.length,0);
}
const stale=fixture("chooser",{landing:"other"});
assert.equal(await stale.run(),false);
assert.equal(stale.actions.length,1);
const again=fixture("chooser",{steps:stale.steps});
assert.equal(await again.run(),false);
assert.equal(again.actions.length,0);
for(const config of [{abortAt:2},{holdAt:2}]){
  const f=fixture("other",config);
  await assert.rejects(f.run());
  assert.equal(f.actions.length,1);
}
const {autoEligible}=await import("./shop-study-review.mjs");
const {messageFor}=await import("./shop-study-alert.mjs");
const state={started:1,code:target.shopCode,phase:"catalog",completed:SHOP_SPECS.slice(0,8).map(s=>({code:s.shopCode,at:1,finished:2}))};
const held={at:3,kind:"catalog",code:target.shopCode,reason:"login required",display:{retained:true,pid:2300}};
assert.ok(autoEligible(held,state));
assert.match(messageFor(held),/自动选择 09 店/);
for(const changed of [{display:{}},{code:"02"},{kind:"learn"},{reason:"doudian_verification_required"},{reason:"doudian_rate_limited"}])
  assert.ok(!autoEligible({...held,...changed},state));
assert.ok(!autoEligible(held,{...state,completed:state.completed.slice(1)}));
console.log("Study login target, exact chooser, ordered store readback and no replay passed");
