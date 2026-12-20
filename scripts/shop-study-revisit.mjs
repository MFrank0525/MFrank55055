import {SHOP_SPECS} from "../dist/src/autolist/shop-rules.js";
import {waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
import {assertDoudianWorkspace} from "../dist/src/browser/doudian-access-action.js";
import {isDoudianLoginPageText} from "../dist/src/business/publish-from-spu/publish-rules.js";

const origin="https://compass.jinritemai.com";
const starts=["/shop/commodity/product-list","/shop/merchandise-traffic"];
const homes=["/shop","/shop/index","/shop/home","/shop/homepage"].flatMap(p=>[p,p+"/"]);
const search="/shop/search/traffic-analysis";
const visits=new WeakSet();
const invalid=reason=>Error("unverified compass revisit "+reason);

// Only the caller can classify a card report as stalled. A real zero, an
// access hold or a failed throttle retry must never reach this path.
export async function revisitCompass(q,shop,signal,guard,wait=waitForAnalysis){
  if(visits.has(q)||!shop?.watermarkText||typeof guard!=="function")throw invalid("request");
  visits.add(q);
  const context=q.context(),tabs=context.pages();
  async function check(paths){
    // The route may have changed before the shop header finishes rendering.
    // Only wait for missing text. A different shop or a hold is conclusive.
    for(let i=0;i<12;i++){
      signal.throwIfAborted();
      await guard();
      await assertDoudianWorkspace(context);
      const url=new URL(q.url()),current=context.pages();
      if(url.pathname.includes("/login"))throw Error("login required");
      if(url.origin!==origin||!paths.includes(url.pathname)||q.isClosed()||!current.includes(q)||
        current.length!==tabs.length||tabs.some(p=>!current.includes(p)))throw invalid("location");
      const body=await q.locator("body").innerText({timeout:4000});
      if(/无权限|权限不足|无权访问|访问受限/.test(body))throw Error("compass_permission_denied");
      if(isDoudianLoginPageText(body)||/登录已失效|请登录|未登录|请重新登录/.test(body))throw Error("login required");
      if(await q.locator('[role="dialog"]:visible,[aria-modal="true"]:visible').count())throw invalid("dialog");
      const names=new Set(body.split("\n").map(s=>s.trim()));
      if(SHOP_SPECS.some(s=>s.watermarkText!==shop.watermarkText&&names.has(s.watermarkText)))throw invalid("shop");
      if(names.has(shop.watermarkText)){
        await guard();
        signal.throwIfAborted();
        return url.pathname;
      }
      await q.waitForTimeout(750);
    }
    throw invalid("shop");
  }
  async function move(from,to,link,label,step){
    const source=await check(from);
    await wait(q,step);
    await check([source]);
    for(let i=0;i<8&&await link.count()===0;i++){
      await q.waitForTimeout(750);
      await check([source]);
    }
    if(await link.count()!==1||(await link.innerText({timeout:2500})).trim()!==label)throw invalid("menu");
    await guard();
    signal.throwIfAborted();
    try{
      await link.click({timeout:6000});
      await q.waitForURL(u=>u.origin!==origin||u.pathname!==source,{waitUntil:"domcontentloaded",timeout:15000});
    }catch{
      await guard();
      await assertDoudianWorkspace(context);
      signal.throwIfAborted();
      throw invalid("navigation");
    }
    return check(to);
  }
  // Home has no data-subway-href. Require the exact visible menu label and
  // a known landing route before considering the read-only Search report.
  const home=q.locator('div[class*="menuName-"]').getByText("首页",{exact:true}).filter({visible:true});
  const landing=await move(starts,homes,home,"首页","revisit-home");
  const report=q.locator('[data-subway-href="'+search+'"]').filter({visible:true,hasText:/^\s*搜索\s*$/});
  await move([landing],[search],report,"搜索","revisit-search");
  return true;
}
