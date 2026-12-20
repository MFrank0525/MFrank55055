// Explicit user recovery only. No credentials, captcha answers or store switches.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {openStudyWindow,retainedStudyWindow,pickPrompt,presentShop,waitForClear} from "./shop-study-window.mjs";
import {observeDoudianAccess,doudianEvidence,watchDoudianAccess} from "../dist/src/browser/doudian-access-action.js";
import {watchCompassAccess} from "./shop-study-signals.mjs";
import {cardView} from "./shop-study-compass.mjs";
import {week} from "../dist/src/autolist/shop-study-rules.js";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
import {SHOP_SPECS} from "../dist/src/autolist/shop-rules.js";
import {detectCurrentShopName} from "../dist/src/business/publish-from-spu/shop-switch-action.js";
import {shopAccessNamesMatch} from "../dist/src/autolist/shop-access-audit-rules.js";
import {root,busy,active,load,read,background,recordFailure,save} from "./shop-study-collect.mjs";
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
async function confirm(signal){
  if(!fs.existsSync(hold))return "没有待核对的学习任务。";
  let event=read(hold);
  const state=load("sequence.json");
  if(!state||!recoverable(event,state))throw Error("当前店铺与暂停记录不符，或仍在限流等待期内。");
  const shop=SHOP_SPECS.find(s=>s.shopCode===event.code);
  if(!shop)throw Error("未知店铺");
  const notified=deliveryStatus()?.status==="sent";
  acknowledgeHold(event);
  const retained=await retainedStudyWindow(event);
  const {context,pid,close}=retained??await openStudyWindow(signal);
  watchDoudianAccess(context);
  const guard=watchCompassAccess(context);
  let completed=false;
  async function reveal(){
    const prompt=await pickPrompt(context.pages(),event.kind==="compass");
    const display=await presentShop(prompt,pid,signal);
    if(read(hold).at!==event.at)throw Error("暂停记录已变更");
    event={...event,display};
    atomicWriteJson(hold,event);
    return display;
  }
  const seen=new Set(notified?[event.reason]:[]);
  async function blocked(reason,source,retryAfter=0){
    if(!seen.has(reason)){
      seen.add(reason);
      fs.copyFileSync(hold,hold+"."+event.at);
      recordFailure(state,Object.assign(Error(reason),{source,retryAfter,display:event.display}));
      event=read(hold);
      await reveal();
      console.log("已暂停，请在学习窗口按平台要求处理。",source);
      console.log("Feishu",await notifyHold());
    }
    if(reason==="doudian_rate_limited"){
      if(read(hold).at===event.at)atomicWriteJson(hold,{...event,source,next:Math.max(event.next??0,retryAfter,Date.now()+900000)});
      throw Error("已限流，请按平台提示等待。");
    }
  }
  async function checkReport(){
    try{await guard()}catch(e){
      if(e.source)await blocked(e.message,e.source,e.retryAfter);
      throw Error("未能确认罗盘恢复，保持暂停。");
    }
  }
  async function ready(page,compass){
    let confirmed=0;
    while(!signal.aborted&&!page.isClosed()){
      await waitForAnalysis(page);
      signal.throwIfAborted();
      if(compass)await checkReport();
      if(doudianEvidence(context)?.code==="doudian_rate_limited")await blocked("doudian_rate_limited","http-429");
      const probe=await observeDoudianAccess(page).catch(()=>null);
      if(!probe){confirmed=0;continue}
      if(probe.code){
        confirmed=0;
        await blocked(probe.code,probe.source);
        continue;
      }
      const url=new URL(page.url());
      if(url.pathname.includes("/login")){
        confirmed=0;
        await blocked("login required","login-page");
        continue;
      }
      const ok=compass?url.origin==="https://compass.jinritemai.com"&&url.pathname.startsWith("/shop")&&
        await page.getByText(shop.watermarkText,{exact:true}).first().isVisible()&&
        await page.locator('[data-subway-href="/shop/commodity/product-list"]').count()>0:
        url.origin==="https://fxg.jinritemai.com"&&url.pathname.startsWith("/ffa/")&&
        shopAccessNamesMatch(await detectCurrentShopName(page).catch(()=>""),shop.watermarkText)&&
        await page.locator('[aria-label="电商罗盘"]').first().isVisible();
      confirmed=ok?confirmed+1:0;
      if(confirmed>=2)return;
    }
    throw Error("未确认原店，保持暂停。");
  }
  try{
    console.log("核对 "+event.code+" 店，请留意学习窗口。若需要，请手动处理验证或选择原店。");
    if(retained){
      await reveal();
      await waitForClear(context,signal);
    }
    let page=context.pages().find(p=>p.url().startsWith("https://fxg.jinritemai.com/"));
    if(!page){
      if(retained)throw Error("未找到原店铺页面，请先在学习窗口内恢复原店。");
      page=context.pages()[0];
      await waitForAnalysis(page);
      signal.throwIfAborted();
      await page.goto(entry,{waitUntil:"domcontentloaded",timeout:30000});
      await reveal();
    }
    await ready(page,false);
    if(event.kind==="compass"){
      signal.throwIfAborted();
      let tab=context.pages().find(p=>p.url().startsWith("https://compass.jinritemai.com/shop"));
      if(!tab){
        await waitForAnalysis(page,"recovery-compass");
        signal.throwIfAborted();
        [tab]=await Promise.all([page.waitForEvent("popup",{timeout:20000}),
          page.locator('[aria-label="电商罗盘"]').first().click({timeout:15000})]);
        await tab.waitForLoadState("domcontentloaded");
      }
      await ready(tab,true);
      if(["doudian_rate_limited","compass_retry_failed"].includes(event.reason)){
        try{
          await cardView(tab,shop,week(Date.now()),signal,guard);
          await ready(tab,true);
        }catch(e){
          if(e.source)await blocked(e.message,e.source,e.retryAfter);
          if(doudianEvidence(context)?.code==="doudian_rate_limited")await blocked("doudian_rate_limited","http-429");
          throw Error("商品卡报表未通过核对，保持暂停。");
        }
      }
      await checkReport();
    }
    signal.throwIfAborted();
    if(doudianEvidence(context)?.code==="doudian_rate_limited")await blocked("doudian_rate_limited","http-429");
    if(read(hold).at!==event.at||load("sequence.json")?.code!==event.code)throw Error("暂停记录已变更");
    if(!await close())throw Error("学习窗口仍打开，保留暂停记录。");
    completed=true;
    save("recovery/"+event.at+".json",{code:event.code,phase:event.kind,at:Date.now(),verified:true});
    fs.writeFileSync(path.join(root,"signed-in"),event.code);
    fs.renameSync(hold,hold+"."+event.at);
    return "已核对 "+event.code+" 店，学习服务将从原断点继续。";
  }finally{if(!completed)await close(true)}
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
