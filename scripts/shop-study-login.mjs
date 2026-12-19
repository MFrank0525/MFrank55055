import fs from "node:fs";
import path from "node:path";
import {chromium} from "playwright";
import {resolveBrowserExecutable} from "../dist/src/browser/launch.js";
import {detectCurrentShopName} from "../dist/src/business/publish-from-spu/shop-switch-action.js";
import {shopAccessNamesMatch} from "../dist/src/autolist/shop-access-audit-rules.js";
import {SHOP_SPECS} from "../dist/src/autolist/shop-rules.js";
import {waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
import {assertDoudianAccess} from "../dist/src/browser/doudian-access-action.js";
import {root,busy,active} from "./shop-study-collect.mjs";

if(process.argv.includes("--resume")){
  const {review}=await import("./shop-study-review.mjs");
  console.log(await review());
  process.exit(0);
}
if(fs.existsSync(path.join(root,"hold")))throw Error("Use --resume to verify the paused shop");
if(active()||busy())throw Error("foreground active");
const profile=path.resolve("data/shop-study-profile");
fs.mkdirSync(profile,{mode:0o700,recursive:true});
const context=await chromium.launchPersistentContext(profile,{executablePath:resolveBrowserExecutable(),headless:false,viewport:null});
try{
  const page=context.pages()[0]??await context.newPage();
  await waitForAnalysis(page);
  await page.goto("https://fxg.jinritemai.com/ffa/g/list",{waitUntil:"domcontentloaded",timeout:35000});
  await waitForAnalysis(page);
  console.log("learning window",new URL(page.url()).pathname);
  for(let i=0;i<360;i++){
    if(page.isClosed())break;
    if(page.url().startsWith("https://fxg.jinritemai.com/ffa/")){
      await assertDoudianAccess(page);
      const name=await detectCurrentShopName(page).catch(()=>"");
      const shop=SHOP_SPECS.find(s=>shopAccessNamesMatch(name,s.watermarkText));
      if(shop){
        await waitForAnalysis(page);
        if(!shopAccessNamesMatch(await detectCurrentShopName(page),shop.watermarkText))continue;
        fs.mkdirSync(root,{mode:0o700,recursive:true});
        fs.writeFileSync(path.join(root,"signed-in"),shop.shopCode);
        console.log("verified",shop.shopCode);
        break;
      }
    }
    await waitForAnalysis(page);
  }
}finally{await context.close()}
