import {doudianHoldIn} from "../dist/src/browser/doudian-access-rules.js";
import {watchCompassAccess} from "./shop-study-signals.mjs";
import {markAnalysis,waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { resolveBrowserExecutable } from "../dist/src/browser/launch.js";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import { watchDoudianAccess, assertDoudianAccess, assertDoudianWorkspace, doudianEvidence } from "../dist/src/browser/doudian-access-action.js";
import { detectCurrentShopName, ensureShopContext } from "../dist/src/business/publish-from-spu/shop-switch-action.js";
import { shopAccessNamesMatch } from "../dist/src/autolist/shop-access-audit-rules.js";
import { parseRow, samples, day } from "../dist/src/autolist/shop-study-rules.js";

const url="https://fxg.jinritemai.com/ffa/g/list";
const isList=r=>new URL(r.url()).origin+new URL(r.url()).pathname==="https://fxg.jinritemai.com/product/tproduct/list";
async function isolated(signal,trace){
  const profile=path.resolve("data/shop-study-profile");
  if(!fs.existsSync(path.join(profile,"Default")))throw Error("login required");
  signal.throwIfAborted();
  const context=await chromium.launchPersistentContext(profile,{executablePath:resolveBrowserExecutable(),
    headless:true,viewport:{width:1650,height:950},timeout:18000});
  let closing;
  async function close(){
    let timer;
    closing??=context.close().then(()=>true,()=>false);
    try{return await Promise.race([closing,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),10000)})])}
    finally{clearTimeout(timer)}
  }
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
      if(tab.url().includes("/login"))throw Error("login required");
    });
    return {page,close,guard};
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

export async function inShop(shop,signal,action){
  const started=Date.now(),trace=[];
  const {page,close,guard}=await isolated(signal,trace);
  const receipt={started,shop:shop.shopCode,trace};
  const name=shop.shopCode+"-"+started+".json";
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),"study-"));
  try{
    await waitForAnalysis(page,"open-catalog");
    await page.goto(url,{waitUntil:"domcontentloaded"});
    await assertDoudianAccess(page);
    if(page.url().includes("/login/"))throw Error("login required");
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
    const result=await action(page);
    await assertDoudianWorkspace(page.context());
    await guard();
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
    const reason=doudianHoldIn(error.message)??(error.message==="login required"?error.message:undefined);
    receipt.result=reason??(signal.aborted?"yielded":"stopped");
    receipt.source=error.source??evidence?.source;
    const compass=evidence&&evidence.code===reason?evidence.compass:error.compass;
    if(compass&&reason==="doudian_rate_limited"&&!await close())throw Object.assign(error,{compass:false,trace:name});
    throw Object.assign(error,{compass,source:receipt.source,trace:name});
  }finally{
    signal.removeEventListener("abort",close);
    await close();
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
