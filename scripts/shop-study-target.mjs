// The browser may return to a default shop or to the authenticated chooser
// after a scan. Only the ordered checkpoint can supply the destination.
import {SHOP_SPECS} from "../dist/src/autolist/shop-rules.js";
import {shopAccessNamesMatch} from "../dist/src/autolist/shop-access-audit-rules.js";
import {detectCurrentShopName} from "../dist/src/business/publish-from-spu/shop-switch-action.js";
import {isDoudianAuthenticatedShopSelectionText,isDoudianLoginPageText} from "../dist/src/business/publish-from-spu/publish-rules.js";
import {waitForAnalysis} from "../dist/src/browser/analysis-pace.js";

const origin="https://fxg.jinritemai.com";
const visible=(page,label)=>page.getByText(label,{exact:true}).filter({visible:true});
const content=page=>page.locator("body").innerText({timeout:2500});
const authenticated=text=>!isDoudianLoginPageText(text)&&isDoudianAuthenticatedShopSelectionText(text);
export async function authenticatedChooser(page){
  try{return new URL(page.url()).origin===origin&&authenticated(await content(page))}
  catch{return false}
}

// A click is recorded before dispatch. After a lost acknowledgement or
// production interruption, only a later step or a readback may proceed.
export async function restoreTarget(page,shop,signal,{
  guard,steps=[],record=()=>{},wait=waitForAnalysis,name=detectCurrentShopName
}){
  if(!SHOP_SPECS.some(s=>s.shopCode===shop.shopCode&&s.watermarkText===shop.watermarkText))return false;
  let confirmed=0,source;
  const readOnly=steps.includes("select");
  const verify=async()=>{
    signal.throwIfAborted();
    await guard();
    signal.throwIfAborted();
  };
  const click=async(step,control)=>{
    if(steps.includes(step)||steps.includes("select")||await control.count()!==1)return false;
    await verify();
    if(new URL(page.url()).origin!==origin||await control.count()!==1)return false;
    signal.throwIfAborted();
    steps.push(step);
    record(step,source);
    await control.click({timeout:6000});
    return true;
  };
  for(let i=0;i<9&&!page.isClosed();i++){
    await wait(page,"recover-shop");
    await verify();
    const url=new URL(page.url());
    if(url.origin!==origin)return false;
    const body=await content(page);
    if(isDoudianLoginPageText(body))return false;
    const workspace=url.pathname.startsWith("/ffa/");
    const choosing=await visible(page,"请选择店铺").count()===1;
    if(choosing&&(workspace||authenticated(body))){
      confirmed=0;
      if(!await click("select",visible(page,shop.watermarkText)))return false;
      continue;
    }
    if(!workspace)return false;
    const header=await name(page);
    const matched=SHOP_SPECS.filter(s=>shopAccessNamesMatch(header,s.watermarkText));
    const current=matched.length===1?matched[0]:undefined;
    const ready=await page.locator('[aria-label="电商罗盘"]').first().isVisible();
    if(ready&&current?.shopCode===shop.shopCode){
      if(++confirmed===2){await verify();return true}
      continue;
    }
    confirmed=0;
    if(readOnly)return false;
    if(!ready||!current||steps.includes("select")){
      if(!steps.length)return false;
      continue;
    }
    if(source&&source!==current.shopCode)return false;
    source=current.shopCode;
    const menu=visible(page,"切换组织/店铺");
    if(await menu.count()){
      if(!await click("switch",menu))return false;
    }else if(!steps.includes("switch")&&!steps.includes("menu")){
      if(!await click("menu",visible(page,current.watermarkText)))return false;
    }
  }
  return false;
}
