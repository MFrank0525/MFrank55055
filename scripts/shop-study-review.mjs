// Login is always manual. After sign-in only the checkpoint's shop may be selected.
import {restoreTarget} from "./shop-study-target.mjs";
import {doudianHoldIn} from "../dist/src/browser/doudian-access-rules.js";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {openStudyWindow,retainedStudyWindow,pickPrompt,presentShop,waitForClear} from "./shop-study-window.mjs";
import {assertDoudianWorkspace,observeDoudianAccess,doudianEvidence,watchDoudianAccess} from "../dist/src/browser/doudian-access-action.js";
import {watchCompassAccess} from "./shop-study-signals.mjs";
import {cardMenu,onCard,openCard} from "./shop-study-card.mjs";
import {cardView} from "./shop-study-compass.mjs";
import {cursor,week} from "../dist/src/autolist/shop-study-rules.js";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {markAnalysis,waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
import {SHOP_SPECS} from "../dist/src/autolist/shop-rules.js";
import {detectCurrentShopName} from "../dist/src/business/publish-from-spu/shop-switch-action.js";
import {shopAccessNamesMatch} from "../dist/src/autolist/shop-access-audit-rules.js";
import {root,busy,active,load,read,background,recordFailure,save,snapshotPath} from "./shop-study-collect.mjs";
import {recoverable,acknowledgeHold,notifyHold,deliveryStatus} from "./shop-study-alert.mjs";

const hold=path.join(root,"hold");
const entry="https://fxg.jinritemai.com/ffa/g/list";
export function installReview(){
  const file=path.join(root,"核对店铺并继续.command");
  const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
  const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
  const script=["#!/bin/zsh","set -e","cd "+quote(repo),quote(process.execPath)+" scripts/shop-study-review.mjs --resume",""].join("\n");
  if(fs.existsSync(file)&&fs.readFileSync(file,"utf8")!==script)throw Error("Local review command changed");
  fs.writeFileSync(file,script,{mode:0o700});
  fs.chmodSync(file,0o700);
}
export function autoEligible(event,state){
  if(event?.reason!=="login required"||!event.display?.retained||!Number.isSafeInteger(event.display.pid)||
    event.display.pid<2||!state||!recoverable(event,state))return false;
  try{return cursor(state,Date.now()).code===event.code}catch{return false}
}

async function confirm(signal,automatic=false){
  if(!fs.existsSync(hold))return automatic?"hold":"没有待核对的学习任务。";
  let event=read(hold);
  const state=load("sequence.json");
  if(automatic&&!autoEligible(event,state))return "hold";
  if(!state||cursor(state,Date.now()).code!==event.code||!recoverable(event,state))throw Error("当前店铺与暂停记录不符，或仍在限流等待期内。");
  const shop=SHOP_SPECS.find(s=>s.shopCode===event.code);
  if(!shop)throw Error("未知店铺");
  const notified=deliveryStatus()?.status==="sent";
  if(!automatic)acknowledgeHold(event);
  const retained=await retainedStudyWindow(event);
  if(!retained&&automatic)return "hold";
  const {context,pid,close}=retained??await openStudyWindow(signal);
  watchDoudianAccess(context);
  const guard=watchCompassAccess(context);
  let completed=false,observed;
  const trace=[];
  function current(){
    // Once the verified browser has closed, finish only the local receipt.
    if(!completed)signal.throwIfAborted();
    const now=read(hold);
    if((!completed&&busy())||now.at!==event.at||now.kind!==event.kind||now.code!==event.code||now.reason!==event.reason||
       JSON.stringify(load("sequence.json"))!==JSON.stringify(state))throw Error("学习断点变更或生产占用");
  }
  async function reveal(){
    const prompt=await pickPrompt(context.pages(),event.kind==="compass");
    const display=await presentShop(prompt,pid,signal);
    if(read(hold).at!==event.at)throw Error("暂停记录已变更");
    event={...event,display};
    atomicWriteJson(hold,event);
    return display;
  }
  const seen=new Set(notified?[event.reason]:[]);
  async function blocked(reason,source,retryAfter=0,scope){
    if(!seen.has(reason)){
      seen.add(reason);
      fs.copyFileSync(hold,hold+"."+event.at);
      recordFailure(state,Object.assign(Error(reason),{source,scope,retryAfter,display:event.display}));
      event=read(hold);
      await reveal();
      console.log("已暂停，请在学习窗口按平台要求处理。",source);
      console.log("Feishu",await notifyHold());
    }
    if(reason==="doudian_rate_limited"){
      if(read(hold).at===event.at)atomicWriteJson(hold,{...event,source,scope,checkedAt:Date.now(),next:Math.max(event.next??0,retryAfter,Date.now()+900000)});
      throw Error("已限流，请按平台提示等待。");
    }
  }
  async function checkReport(){
    try{await guard()}catch(e){
      if(e.source)await blocked(e.message,e.source,e.retryAfter,e.scope);
      throw Error("未能确认罗盘恢复，保持暂停。");
    }
  }
  async function readyCompass(page){
    let confirmed=0;
    for(let attempt=0;attempt<8&&!signal.aborted&&!page.isClosed();attempt++){
      await waitForAnalysis(page);
      signal.throwIfAborted();
      await checkReport();
      if(doudianEvidence(context)?.code==="doudian_rate_limited")await blocked("doudian_rate_limited","http-429");
      const probe=await observeDoudianAccess(page).catch(()=>null);
      if(!probe){confirmed=0;continue}
      if(probe.code){
        confirmed=0;
        await blocked(probe.code,probe.source);
        throw Error(probe.code);
      }
      const url=new URL(page.url());
      if(url.pathname.includes("/login")){
        confirmed=0;
        await blocked("login required","login-page");
        throw Error("login required");
      }
      const ok=url.origin==="https://compass.jinritemai.com"&&url.pathname.startsWith("/shop")&&
        await page.getByText(shop.watermarkText,{exact:true}).first().isVisible()&&
        await page.locator('[data-subway-href="/shop/commodity/product-list"]').count()>0;
      confirmed=ok?confirmed+1:0;
      if(confirmed>=2)return;
    }
    throw Error("未确认原店，保持暂停。");
  }
  try{
    if(!automatic)console.log("核对 "+event.code+" 店。登录后将自动选择断点对应的店铺。");
    if(retained&&!automatic){
      await reveal();
      await waitForClear(context,signal);
    }
    const seller=p=>p.url().startsWith("https://fxg.jinritemai.com/");
    const sellers=context.pages().filter(seller);
    if(sellers.length>1)return automatic?"hold":"学习窗口有多个店铺页面，已保留断点。";
    let page=sellers[0];
    if(!page){
      if(automatic)return "hold";
      if(retained)throw Error("未找到学习窗口内的店铺页面，已保留断点。");
      page=context.pages()[0];
      await waitForAnalysis(page);
      signal.throwIfAborted();
      await page.goto(entry,{waitUntil:"domcontentloaded",timeout:30000});
      await reveal();
      await waitForClear(context,signal);
    }
    const safe=async()=>{
      current();
      if(context.pages().filter(seller).length!==1||!seller(page)||context.pages().some(p=>!seller(p)&&
        !p.url().startsWith("https://compass.jinritemai.com/")&&p.url()!=="about:blank"))throw Error("学习窗口已变化");
      await assertDoudianWorkspace(context);
      await guard();
      const prompt=await pickPrompt(context.pages(),event.kind==="compass");
      if(prompt.code)throw Error(prompt.code);
      current();
    };
    markAnalysis(page,async(_tab,timing)=>{current();trace.push(timing)});
    const steps=[...(event.route?.steps??[])];
    const verified=await restoreTarget(page,shop,signal,{guard:safe,steps,record:(step,from)=>{
      current();
      event={...event,route:{from:event.route?.from??from,steps,at:Date.now()}};
      atomicWriteJson(hold,event);
    }});
    if(!verified)return automatic?"hold":"尚未核实目标店，保留原窗口和断点。";
    await safe();
    if(event.kind==="compass"){
      signal.throwIfAborted();
      const tabs=context.pages().filter(p=>p.url().startsWith("https://compass.jinritemai.com/shop"));
      if(tabs.length>1)return automatic?"hold":"有多个罗盘页面，等待确认原店。";
      let tab=tabs[0];
      if(!tab){
        if(steps.includes("compass"))return automatic?"hold":"等待核对原罗盘页面。";
        await waitForAnalysis(page,"recovery-compass");
        await safe();
        if(!shopAccessNamesMatch(await detectCurrentShopName(page),shop.watermarkText))throw Error("原店已变化");
        const entry=page.locator('[aria-label="电商罗盘"]').filter({visible:true});
        if(await entry.count()!==1)throw Error("无法确认罗盘入口");
        current();
        steps.push("compass");
        event={...event,route:{...event.route,steps,at:Date.now()}};
        atomicWriteJson(hold,event);
        [tab]=await Promise.all([page.waitForEvent("popup",{timeout:20000}),
          entry.click({timeout:15000})]);
        await tab.waitForLoadState("domcontentloaded");
      }
      await readyCompass(tab);
      if(["doudian_rate_limited","compass_retry_failed","compass_permission_denied"].includes(event.reason)){
        try{
          const catalog=load(snapshotPath("catalog",event.code));
          if(catalog?.at===state.at&&(onCard(tab)||await cardMenu(tab).count()===1)){
            observed=await openCard(tab,shop,catalog,signal,safe);
          }else await cardView(tab,shop,week(Date.now()),signal,guard);
          await readyCompass(tab);
        }catch(e){
          if(e.source)await blocked(e.message,e.source,e.retryAfter,e.scope);
          if(doudianEvidence(context)?.code==="doudian_rate_limited")await blocked("doudian_rate_limited","http-429");
          if(e.message==="compass_permission_denied"||e.message==="login required"||doudianHoldIn(e.message))throw e;
          const stage=String(e.message).match(/^[a-z -]{1,60}$/)?.[0]??"readback";
          throw Error("商品卡报表未通过核对，保持暂停。"+stage);
        }
      }
      await checkReport();
    }
    signal.throwIfAborted();
    if(doudianEvidence(context)?.code==="doudian_rate_limited")await blocked("doudian_rate_limited","http-429");
    await safe();
    if(!shopAccessNamesMatch(await detectCurrentShopName(page),shop.watermarkText))throw Error("原店已变化");
    current();
    if(!await close())throw Error("学习窗口仍打开，保留暂停记录。");
    completed=true;
    current();
    if(observed)save(snapshotPath("card-recovery",event.code,observed.at),observed);
    save("recovery/"+event.at+".json",{code:event.code,phase:event.kind,at:Date.now(),verified:true,
      ...(observed?{cardRows:observed.rows.length,cardPages:observed.pages.length}:{}),
      automatic,from:event.route?.from,steps,trace});
    fs.writeFileSync(path.join(root,"signed-in"),event.code);
    fs.renameSync(hold,hold+"."+event.at);
    return automatic?"recovered":"已核对 "+event.code+" 店，学习服务将从原断点继续。";
  }catch(err){
    const evidence=doudianEvidence(context);
    const reason=evidence?.code??doudianHoldIn(String(err?.message))??(["login required","compass_permission_denied"].includes(err.message)?err.message:null);
    if(reason&&!signal.aborted&&read(hold).at===event.at&&reason!==event.reason)
      await blocked(reason,evidence?.source??err.source??"page-prompt",err.retryAfter,err.scope);
    if(automatic&&reason)return "hold";
    throw err;
  }finally{if(!completed)await close(true)}
}

export async function resumeLogin(){
  if(!fs.existsSync(hold)||!autoEligible(read(hold),load("sequence.json")))return "hold";
  try{return await background(signal=>confirm(signal,true),100000)}
  catch{console.warn("Login readback deferred. Check the original study window.");return "hold"}
}

export async function review(){
  if(!fs.existsSync(hold))return "没有待核对的学习任务。";
  for(let i=0;i<600&&active()&&!busy();i++)await delay(2000);
  if(active()||busy())return "项目正在工作，仍保留暂停记录。";
  return background(confirm,1200000);
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  if(process.argv[2]==="install")installReview();
  else if(process.argv[2]==="--resume")console.log(await review());
  else throw Error("install | --resume");
}
