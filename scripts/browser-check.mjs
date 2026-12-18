// On-demand, read-only test of the project's two dedicated connections.
// No navigation, login, shop switch, editor interaction, history or tab creation.
import path from "node:path";
import {existingShopBrowser,attachOwnedBrowser,disconnectAutomationBrowserConnections} from "../dist/src/browser/launch.js";
import {acquireBrowserProfileLease,releaseBrowserProfileLease} from "../dist/src/browser/profile-lease.js";
import {doudianHoldIn} from "../dist/src/browser/doudian-access-rules.js";
import {detectCurrentShopName,isDoudianLoginRequired} from "../dist/src/business/publish-from-spu/shop-switch-action.js";
import {SHOP_SPECS} from "../dist/src/autolist/shop-rules.js";
import {library} from "../dist/src/autolist/scene-learning.js";
import {webDirectory} from "../dist/src/autolist/scene-web-queue.js";
import {binding} from "./scene-web.mjs";
import {withTab,inspect} from "./scene-web-browser.mjs";

async function probe(leaseFile,work) {
  const lease={leaseFile};
  try { acquireBrowserProfileLease(lease); }
  catch { return {ok:false,state:"busy-or-lease-error"}; }
  try { return await work(); }
  catch(e) {
    const state=doudianHoldIn(String(e)) ||
      (/^(?:browser-[a-z-]+|invalid-binding|wrong-topic|platform-hold|expected-one-project-tab|login-or-editor)$/.test(e.message)
       ? e.message : "read-failed");
    return {ok:false,state};
  } finally { releaseBrowserProfileLease(lease); }
}

async function shop() {
  const prior=existingShopBrowser();
  if(!prior)return {ok:false,state:"no-project-browser"};
  const {userDataDir,port,pid}=prior;
  try {
    const browser=await attachOwnedBrowser(userDataDir,port,pid);
    const tabs=browser.contexts().flatMap(c=>c.pages()).filter(page=>{
      try{return !page.isClosed() && new URL(page.url()).origin==="https://fxg.jinritemai.com";}
      catch{return false;}
    });
    const info={port,profile:path.basename(userDataDir),tabs:tabs.length};
    if(!tabs.length)return {...info,ok:false,state:"no-shop-tab"};
    const page=tabs[0];
    if(await isDoudianLoginRequired(page))return {...info,ok:false,state:"login-required"};
    const header=await detectCurrentShopName(page);
    const matched=SHOP_SPECS.filter(s=>header.includes(s.watermarkText));
    const management=await page.getByText("商品管理",{exact:true}).filter({visible:true}).count()>0;
    const workspace=await page.evaluate(()=>["商品","订单","商品管理","商品创建","发布商品","商品发布","商品列表","抖店首页","商品素材","商品诊断","店铺","营销","商品发布记录"].filter(label=>document.body.innerText.split(/\n/).some(t=>t.trim()===label)));
    const ok=matched.length===1 && (management||workspace.includes("商品创建")||workspace.length>=2);
    return {...info,ok,state:ok?"ready":"shop-unconfirmed",management,workspace,
      shop:matched.length===1?matched[0].watermarkText:undefined,mainShop:matched.length===1&&matched[0].shopCode==="11"};
  } finally { await disconnectAutomationBrowserConnections(); }
}
async function teacher(){
  const url=binding(library);
  if(!url)return {ok:false,state:"unbound"};
  return withTab(async page=>{
    if(page.url()!==url){
      const route=new URL(page.url()).pathname;
      const boundLink=await page.locator('a[href="'+new URL(url).pathname+'"]').count()===1;
      return {ok:false,state:"wrong-topic",fixedTopic:false,boundLink,
        current:route==="/"?"home":route.startsWith("/a/chat/s/")?"conversation":route.includes("login")?"login":"other",
        editor:await page.locator("textarea:visible").count()===1, samePath:route===new URL(url).pathname};
    }
    const state=await inspect(page,url);
    return {ok:true,state:state.generating?"generating":"ready",fixedTopic:true};
  });
}
const doudian=await probe(path.resolve("data/auto-listing/control/doudian-browser-owner.json"),shop);
const deepseek=await probe(path.join(webDirectory(library),"owner.json"),teacher);
console.log(JSON.stringify({doudian,deepseek},null,2));
if(!doudian.ok||!deepseek.ok)process.exitCode=1;
