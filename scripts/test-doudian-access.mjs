import assert from "node:assert/strict";
import "./test-doudian-presentation.mjs";
import { chromium } from "playwright";
import { cardView } from "./shop-study-compass.mjs";
import { watchCompassAccess } from "./shop-study-signals.mjs";
import { assertDoudianAccess, assertDoudianWorkspace, watchDoudianAccess, observeDoudianAccess, doudianEvidence } from "../dist/src/browser/doudian-access-action.js";
import { visibleDoudianHold, doudianHoldIn } from "../dist/src/browser/doudian-access-rules.js";
import { isDoudianLoginRequiredFailure } from "../dist/src/autolist/doudian-login-recovery-rules.js";
import { shouldRecoverFullFlowAfterChildFailure } from "../dist/src/autolist/batch-continuation-rules.js";
import { recordPublishFailure } from "../dist/src/autolist/failure-circuit-breaker.js";
import { classifyPublishFailure, evaluatePublishResult, shouldRetryPublishFailure } from "../dist/src/business/publish-from-spu/publish-rules.js";
import { clickLocatorWithTransientUiRecovery } from "../dist/src/business/publish-from-spu/browser-session.js";
import { dismissTransientOverlays } from "../dist/src/business/publish-from-spu/dom-actions.js";
import { recoverPlatformSpuDataErrorSurface } from "../dist/src/business/publish-from-spu/platform-spu-query-action.js";

const verification = "doudian_verification_required";
const limited = "doudian_rate_limited";
assert.equal(isDoudianLoginRequiredFailure("Doudian login required"), true);
assert.equal(doudianHoldIn("image provider 429 操作频繁，请稍后再试"), undefined);
for (const label of ["扫码登录", "获取验证码", "安全验证帮助", "如何解决操作频繁", "数据异常请刷新重试"]) {
  assert.equal(visibleDoudianHold(label), undefined);
}
for (const [text,code] of [["请 完成 安全验证",verification],["拖动滑块完成拼图",verification],["操作过于频繁，请稍后再试",limited]]) {
  assert.equal(visibleDoudianHold(text),code);
  const message = "Publish failed at published: Doudian login required " + code;
  assert.equal(classifyPublishFailure(message),code);
  assert.equal(isDoudianLoginRequiredFailure(message),false);
  assert.equal(shouldRetryPublishFailure(code,0),false);
  assert.equal(recordPublishFailure({signature:"",consecutive:0,open:false},{stage:"publish",errorClass:code}).open,true);
  assert.equal(shouldRecoverFullFlowAfterChildFailure({childMode:"full", exitCode:1, batchComplete:false,
    retryableFailureMessage:message, publishAttemptState:"not_attempted",recoveryAttempts:0,maxRecoveryAttempts:3}), false);
  const before = evaluatePublishResult({message,publishClickAttempted:false});
  assert.equal(before.finalVerifyStatus,"not_checked");
  assert.equal(before.errorClass,code);
  const after = evaluatePublishResult({message,publishClickAttempted:true,publishIssue:"timeout"});
  assert.equal(after.finalVerifyStatus,"submit_accepted_unconfirmed");
  assert.equal(after.errorClass,"final_publish_state_uncertain");
  assert.equal(doudianHoldIn(after.issue),code);
}

const browser = await chromium.launch({headless:true});
try {
  const blank = await browser.newPage();
  await blank.setContent('<div style="opacity:0"><div id="captcha_container" style="width:0;height:0"></div></div>');
  assert.equal((await observeDoudianAccess(blank)).source,"unconfirmed-element");
  await assert.rejects(assertDoudianAccess(blank),new RegExp(verification));
  assert.equal(doudianEvidence(blank.context()).source,"unconfirmed-element");
  const page = await browser.newPage();
  await page.setContent('<div hidden>请完成安全验证</div><button onclick="this.textContent=123">查询</button>');
  await assertDoudianAccess(page);
  await page.locator("div").evaluate(node=>node.hidden=false);
  await assert.rejects(clickLocatorWithTransientUiRecovery(page.locator("button")),new RegExp(verification));
  assert.equal(await page.locator("button").textContent(),"查询");
  assert.equal(doudianEvidence(page.context()).source,"page-text");
  await page.locator("div").evaluate(node=>node.remove());
  assert.equal((await observeDoudianAccess(page)).code,undefined);
  await assert.rejects(assertDoudianAccess(page),new RegExp(verification));
  const second = await browser.newPage();
  await second.setContent('<iframe title="安全验证"></iframe>');
  await second.evaluate(()=>document.addEventListener("keydown",()=>document.querySelector("iframe")?.remove()));
  await assert.rejects(dismissTransientOverlays(second),new RegExp(verification));
  assert.equal(await second.locator("iframe").count(),1);
  assert.equal(doudianEvidence(second.context()).source,"visible-element");

  const retry = await browser.newPage();
  await retry.setContent('<div>数据异常请刷新重试</div><div role="alert">请求过于频繁，请稍后再试</div><button onclick="this.remove()">立即刷新</button>');
  await assert.rejects(recoverPlatformSpuDataErrorSurface(retry),new RegExp(limited));
  assert.equal(await retry.locator("button").count(),1);

  const context = await browser.newContext({serviceWorkers:"block"});
  watchDoudianAccess(context);
  const shop = await context.newPage();
  // All URLs are fulfilled locally. No seller credentials or remote requests.
  await context.route("**/*",route=>route.fulfill({status:429,contentType:"text/html",body:"Busy"}));
  await shop.goto("https://jinritemai.com.invalid/");
  await assertDoudianAccess(shop);
  await shop.goto("https://fxg.jinritemai.com/fixture");
  await assert.rejects(assertDoudianWorkspace(context),new RegExp(limited));
  await assert.rejects(assertDoudianAccess(await context.newPage()),new RegExp(limited));
  assert.equal(doudianEvidence(context).source,"http-429");
  assert.equal(doudianEvidence(context).compass,false);
  const message=await browser.newPage({serviceWorkers:"block"});
  await message.route("**/*",route=>route.fulfill({contentType:"text/html",body:'<meta charset="utf-8"><div role="alert">请求频繁，请稍后再试</div>'}));
  await message.goto("https://compass.jinritemai.com/shop");
  await assert.rejects(assertDoudianAccess(message),new RegExp(limited));
  assert.equal(doudianEvidence(message.context()).compass,true);
  await message.close();

  // Reproduce a silent Compass business limit over HTTP 200 in a fully
  // routed local fixture. Do not click the card if the initial view is limited.
  for(const phase of ["landing","card","healthy"]){
    const isolated=await browser.newContext({serviceWorkers:"block"});
    const guard=watchCompassAccess(isolated);
    watchDoudianAccess(isolated);
    const q=await isolated.newPage();
    const link="/compass_api/shop/product/product/product_list?sale_type=1&terminal_type=0&begin_date=2026/12/13+00:00:00&end_date=2026/12/19+00:00:00";
    let clicks=0;
    await isolated.route("**/*",route=>{
      const uri=new URL(route.request().url());
      if(uri.pathname==="/shop/commodity/product-list")return route.fulfill({contentType:"text/html",body:
        '<meta charset="utf-8"><div>演示店</div><div>2026/12/13 - 2026/12/19</div><label><span>商品卡</span></label>'+
        '<script>fetch("'+link+'&content_type=0");document.querySelector("span").onclick=()=>fetch("'+link+'&content_type=4")</script>'});
      const selected=uri.searchParams.get("content_type")==="4";
      if(selected)clicks++;
      return route.fulfill({status:200,json:phase===(selected?"card":"landing")?
        {code:11001,msg:"请求过于频繁，请稍后再试",data:null}:{code:0,data:[{}],page_result:{page_no:1,total:1}}});
    });
    const confirm=cardView(q,{watermarkText:"演示店"},{from:"2026-12-13",to:"2026-12-19"},new AbortController().signal,guard);
    if(phase==="healthy")assert.equal(await confirm,"available");
    else await assert.rejects(confirm,{message:limited,source:"compass-11001"});
    assert.equal(clicks,phase==="landing"?0:1);
    await isolated.close();
  }
} finally {
  await browser.close();
}
console.log("Doudian access hold rules and offline browser checks passed");
