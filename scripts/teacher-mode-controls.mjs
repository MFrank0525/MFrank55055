import {waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
const labels={thinking:/^\s*(深度思考|DeepThink)\s*$/i,search:/^\s*(智能搜索|联网搜索|Search)\s*$/i};
function unknown(){throw Error("mode-unavailable")}
export function controls(page,guard){
  const box=page.locator('textarea[placeholder*="DeepSeek"]:visible')
    .locator("xpath=ancestor::*[.//*[@aria-pressed]][1]");
  const button=part=>box.locator("[aria-pressed]:visible").filter({hasText:labels[part]});
  async function status(part){
    const target=button(part);
    if(await target.count()!==1||await target.getAttribute("aria-disabled")==="true")unknown();
    const v=await target.getAttribute("aria-pressed");
    if(v!=="true"&&v!=="false")unknown();
    return v==="true";
  }
  return {
    guard,
    wait:part=>waitForAnalysis(page,"mode-"+part),
    read:async()=>{
      try{
        if(await box.count()!==1||await box.locator(".ds-message").count())unknown();
        return {search:await status("search"),thinking:await status("thinking")};
      }catch{unknown()}
    },
    toggle:async part=>{
      try{
        const target=button(part);
        const before=await status(part);
        await target.click({timeout:4500});
        for(let i=0;i<15;i++){
          await page.waitForTimeout(200);
          if(await status(part)!==before)return;
        }
      }catch{}
      await guard();
      unknown();
    }
  };
}
