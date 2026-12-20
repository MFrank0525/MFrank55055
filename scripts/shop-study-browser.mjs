import {authenticatedChooser,restoreTarget} from "./shop-study-target.mjs";
import {doudianHoldIn} from "../dist/src/browser/doudian-access-rules.js";
import {watchCompassAccess} from "./shop-study-signals.mjs";
import {markAnalysis,waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {openStudyWindow,pickPrompt,policy,presentShop} from "./shop-study-window.mjs";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import { watchDoudianAccess, assertDoudianAccess, assertDoudianWorkspace, doudianEvidence } from "../dist/src/browser/doudian-access-action.js";
import { detectCurrentShopName, ensureShopContext } from "../dist/src/business/publish-from-spu/shop-switch-action.js";
import { shopAccessNamesMatch } from "../dist/src/autolist/shop-access-audit-rules.js";
import { parseRow, samples, day } from "../dist/src/autolist/shop-study-rules.js";

const url="https://fxg.jinritemai.com/ffa/g/list";
const isList=r=>new URL(r.url()).origin+new URL(r.url()).pathname==="https://fxg.jinritemai.com/product/tproduct/list";
async function isolated(signal,trace,launch=openStudyWindow){
  const profile=path.resolve("data/shop-study-profile");
  if(!fs.existsSync(path.join(profile,"Default")))throw Error("login required");
  signal.throwIfAborted();
  const {context,pid,close:finish}=await launch(signal);
  let closing;
  async function close(){
    let timer;
    closing??=finish(false).catch(()=>false);
    try{return await Promise.race([closing,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),10000)})])}
    finally{clearTimeout(timer)}
  }
  const retain=()=>finish(true);
  signal.addEventListener("abort",close,{once:true});
  try{
    signal.throwIfAborted();
    watchDoudianAccess(context);
    const guard=watchCompassAccess(context);
    const page=context.pages()[0]??await context.newPage();
    page.setDefaultTimeout(12000);
    page.setDefaultNavigationTimeout(24000);
    markAnalysis(page,async (tab,wait)=>{
      signal.throwIfAborted();
      trace.push(wait);
      await guard();
      await assertDoudianAccess(tab);
      if(new URL(tab.url()).pathname.includes("/login")&&!await authenticatedChooser(tab))throw Error("login required");
    });
    return {page,pid,close,guard,retain};
  }catch(e){await close();throw e}
}

async function check(page,shop){
  await assertDoudianAccess(page);
  for(let i=0;i<6;i++){
    if(page.url().includes("/login"))throw Error("login required");
    if(page.url().startsWith(url)&&shopAccessNamesMatch(await detectCurrentShopName(page),shop.watermarkText))return;
    await page.waitForTimeout(700);
  }
  throw Error("shop mismatch");
}

export async function inShop(shop,signal,action,{retry=false,launch=openStudyWindow,show=undefined}={}){
  const started=Date.now(),trace=[];
  const {page,pid,close,guard,retain}=await isolated(signal,trace,launch);
  let transfer=false;
  const receipt={started,shop:shop.shopCode,trace};
  const name=shop.shopCode+"-"+started+".json";
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),"study-"));
  try{
    await waitForAnalysis(page,"open-catalog");
    await page.goto(url,{waitUntil:"domcontentloaded"});
    await assertDoudianAccess(page);
    if(new URL(page.url()).pathname.includes("/login")){
      // A signed-in selector may keep the login URL. Never visit an arbitrary
      // first shop or run catalog actions while a real login screen is present.
      await waitForAnalysis(page,"check-login");
      if(new URL(page.url()).pathname.includes("/login")){
        if(!await authenticatedChooser(page)||!await restoreTarget(page,shop,signal,{guard:async()=>{
          await assertDoudianWorkspace(page.context());
          await guard();
        }}))throw Error("login required");
        await waitForAnalysis(page,"confirm-shop");
        await page.goto(url,{waitUntil:"domcontentloaded"});
      }
    }
    await page.locator("tr[data-row-key]").first().waitFor({timeout:18000}).catch(async e=>{
      await assertDoudianAccess(page);
      if(page.url().includes("/login"))throw Error("login required");
      throw e;
    });
    await waitForAnalysis(page);
    if(!shopAccessNamesMatch(await detectCurrentShopName(page),shop.watermarkText)){
      await ensureShopContext(page,scratch,shop.watermarkText);
      await waitForAnalysis(page,"confirm-shop");
      await page.goto(url,{waitUntil:"domcontentloaded"});
      await page.locator("tr[data-row-key]").first().waitFor();
    }
    await check(page,shop);
    const result=await action(page,guard);
    await assertDoudianWorkspace(page.context());
    await guard();
    if(retry&&(result?.unavailable||result?.code!==shop.shopCode))throw Error("unconfirmed compass report");
    receipt.result="complete";
    return result;
  }catch(error){
    if(!signal.aborted){
      try{await assertDoudianWorkspace(page.context())}catch(e){
        if(doudianEvidence(page.context()))error=e;
      }
    }
    const evidence=doudianEvidence(page.context());
    if(!signal.aborted)try{await guard()}catch(e){
      if(e.source&&evidence?.code!=="doudian_verification_required"&&
         (e.message!=="doudian_rate_limited"||!error.message.includes("login required")))error=e;
    }
    let reason=doudianHoldIn(error.message)??(error.message==="compass_permission_denied"?error.message:undefined)??(/login required|登录|扫码/i.test(error.message)?"login required":undefined);
    const compass=evidence&&evidence.code===reason?evidence.compass:error.compass;
    receipt.source=error.source??evidence?.source;
    receipt.scope=error.scope;
    const prompt=signal.aborted?{}:await pickPrompt(page.context().pages(),!!compass||reason==="compass_permission_denied"||retry);
    if(prompt.code&&(!reason||reason==="doudian_rate_limited"&&prompt.code!==reason)){
      error=Error(prompt.code);
      reason=prompt.code;
      receipt.source="page-prompt";
    }
    receipt.result=reason??(signal.aborted?"yielded":"stopped");
    const observed=prompt.code??(["notice","page-text"].includes(evidence?.source)?evidence.code:undefined);
    const handling=policy(reason,compass,retry,observed);
    if(!signal.aborted&&handling==="hold"){
      // Release the worker lease after handing Chrome to the operator. No
      // automated navigation in a held profile, even if foregrounding fails.
      transfer=!!pid;
      if(transfer)signal.removeEventListener("abort",close);
      receipt.display=await presentShop(prompt,pid,signal,show);
    }
    if(handling==="cooldown"&&!await close())throw Object.assign(error,{compass:false,trace:name});
    // visitCompass grants a retry only when the browser has really closed.
    throw Object.assign(error,{compass:handling==="cooldown"&&!!compass,source:receipt.source,trace:name,display:receipt.display});
  }finally{
    signal.removeEventListener("abort",close);
    if(transfer)await retain();
    else await close();
    atomicWriteJson(path.join(os.homedir(),"MFrank55055-commerce","timing",name),{...receipt,finished:Date.now()});
    fs.rmSync(scratch,{recursive:true,force:true});
  }
}

export async function collectListings(page,shop,signal){
  const now=Date.now();
  let total,store;
  const pages=[];
  async function read(order,index,click){
    signal.throwIfAborted();
    await check(page,shop);
    await waitForAnalysis(page,order+"-"+index);
    await check(page,shop);
    const [response]=await Promise.all([page.waitForResponse(isList,{timeout:20000}),click()]);
    await assertDoudianAccess(page);
    const query=new URL(response.url()).searchParams;
    const body=await response.json();
    if(!response.ok()||query.get("sort")!=="desc"||query.get("order_field")!==order||
       query.get("status")!=="0"||query.get("page")!==String(index)||body.page!==index||
       !Number.isSafeInteger(body.total)||body.total<=0||!Number.isSafeInteger(body.size)||body.size<1||
       body.data.length!==Math.min(body.size,body.total-index*body.size)||!body.data.length)
      throw Error("unverified sort or page");
    total??=body.total;
    const rows=body.data.map(parseRow);
    store??=rows[0].shop;
    if(body.total!==total||rows.some(r=>r.shop!==store))throw Error("listing shop or count changed");
    // This table is virtualized. Pagination can leave the viewport near the bottom.
    await waitForAnalysis(page,"verify-rows");
    await page.getByRole("columnheader",{name:"总销量"}).scrollIntoViewIfNeeded();
    const verified=await page.waitForFunction(ids=>{
      for(const tr of document.querySelectorAll("tr[data-row-key]")){
        const id=tr.getAttribute("data-row-key");
        const src=tr.querySelector("img")?.src;
        if(ids.includes(id)&&src?.startsWith("https://")&&tr.getClientRects().length&&tr.innerText.includes(id))
          return {id,img:new URL(src).pathname};
      }
    },rows.map(r=>r.id),{timeout:12000});
    const {id,img}=await verified.jsonValue();
    const row=rows.find(r=>r.id===id);
    if(!row||!img.includes(row.img.split("/").pop()))throw Error("cover mismatch");
    if(order==="sell_num"){
      await page.locator('th[aria-sort="descending"]').filter({hasText:"总销量"}).waitFor();
    }else{
      await page.locator('th [title="上架时间降序"]').waitFor();
    }
    await check(page,shop);
    pages.push({order,index,size:rows.length,verified:id,first:rows[0].id,last:rows.at(-1).id});
    return rows;
  }
  async function next(order,i){
    return read(order,i,()=>page.locator('li[title="下一页"][aria-disabled="false"]').click());
  }
  let latest=await read("audit_time",0,()=>page.goto(url,{waitUntil:"domcontentloaded"}));
  const size=page.locator('li[class*="pagination-options"] .ecom-g-select-selector');
  if(latest.length<100&&latest.length<total&&await size.count()===1){
    await waitForAnalysis(page,"page-size");
    await check(page,shop);
    await size.click();
    const hundred=page.locator('.ecom-g-select-item-option:visible').filter({hasText:/^100 条\/页$/});
    await hundred.waitFor();
    latest=await read("audit_time",0,()=>hundred.click());
  }
  for(let i=1;latest.length<total && latest.at(-1).listed>=now-30*day;i++)latest.push(...await next("audit_time",i));
  const top=await read("sell_num",0,()=>page.getByRole("columnheader",{name:"总销量"}).click());
  for(let i=1;top.length<Math.min(200,total);i++)top.push(...await next("sell_num",i));
  const rows=samples(top,latest,now);
  return {at:now,code:shop.shopCode,shop:store,total,pages,rows};
}
