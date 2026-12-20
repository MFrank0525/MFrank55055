// Standalone, real-clock acceptance test. Run in its own Node process.
// Every tab uses a blank temporary profile with all requests fulfilled locally.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {chromium} from "playwright";
import {SHOP_SPECS,getOrderedShopCodes} from "../dist/src/autolist/shop-rules.js";
import {week} from "../dist/src/autolist/shop-study-rules.js";

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"compass-test-"));
const previous=process.cwd(),home=process.env.HOME;
const launch=chromium.launchPersistentContext.bind(chromium);
const executablePath=chromium.executablePath();
const blocked=process.argv.includes("--blocked");
const lines=[],started=[],closed=[];
try{
  process.env.HOME=tmp;
  process.chdir(tmp);
  globalThis.fetch=async()=>{throw Error("network disabled")};
  const {root,vault,save,load,snapshotPath,read,captureStore}=await import("./shop-study-collect.mjs");
  assert.equal(root,path.join(tmp,"MFrank55055-commerce"));
  assert.equal(vault,path.join(tmp,"MFrank55055-commerce-vault"));
  const {studyTick}=await import("./shop-study-worker.mjs");
  const code=getOrderedShopCodes()[0],shop=SHOP_SPECS.find(s=>s.shopCode===code).watermarkText;
  const at=Date.now(),w=week(at),from=w.from.replaceAll("-","/"),to=w.to.replaceAll("-","/");
  const profile=path.resolve("data/shop-study-profile");
  const api="/compass_api/shop/product/product/product_list?sale_type=1&terminal_type=0&content_type=4&begin_date="+from+"+00:00:00&end_date="+to+"+00:00:00";
  fs.mkdirSync(path.join(profile,"Default"),{recursive:true});
  save("sequence.json",{code,at,started:at,phase:"compass",completed:[]});
  save(snapshotPath("catalog",code,at),{code,at,shop:"1",rows:[]});
  fs.writeFileSync(path.join(root,"signed-in"),code);
  fs.writeFileSync(path.join(vault,"last-verified"),"");
  chromium.launchPersistentContext=async(dir,options)=>{
    assert.equal(dir,profile);
    assert.equal(closed.length,started.length);
    assert.ok(started.length<2);
    started.push(Date.now());
    const context=await launch(dir,{...options,executablePath,serviceWorkers:"block"});
    context.once("close",()=>closed.push(Date.now()));
    await context.route("**/*",route=>{
      const {pathname}=new URL(route.request().url());
      const html=body=>route.fulfill({contentType:"text/html",body:'<meta charset="utf-8">'+body});
      if(pathname==="/ffa/g/list")return html('<div style="position:absolute;right:10px">'+shop+'</div>'+
        '<table><tr data-row-key="1"><td>商品</td></tr></table>'+
        '<a aria-label="电商罗盘" target="_blank" href="https://compass.jinritemai.com/shop">电商罗盘</a>');
      if(pathname==="/shop")return html('<div>'+shop+'</div><a data-subway-href="/shop/commodity/product-list">商品</a>');
      if(pathname==="/shop/commodity/product-list")return html('<div>'+shop+'</div><div>'+from+" - "+to+'</div>'+
        '<label><span>商品卡</span></label><div>暂无数据</div>'+
        '<script>document.querySelector("span").onclick=()=>fetch("'+api+'")</script>');
      if(pathname===api.split("?")[0]){
        lines.push(started.length);
        if(started.length===1)return route.fulfill({json:{code:11001,msg:"请求过于频繁，请稍后再试",data:null}});
        if(blocked)return route.fulfill({status:429,json:{code:429}});
        return route.fulfill({json:{code:0,page_result:{page_no:1,total:0},data:[]}});
      }
      return route.abort();
    });
    return context;
  };
  let presented=0;
  const readShop=(state,signal)=>captureStore(state,signal,{
    launch:async()=>{
      const context=await chromium.launchPersistentContext(profile,{headless:true,viewport:{width:1650,height:950}});
      return {context,close:async()=>{await context.close();return true}};
    },
    show:async page=>{
      assert.equal(new URL(page.url()).pathname,"/shop/commodity/product-list");
      presented++;
      return {shown:true};
    }
  });
  const result=await studyTick({readShop});
  assert.equal(presented,Number(blocked),JSON.stringify({result,lines,started,closed,
    ...(fs.existsSync(path.join(root,"ordered-retry.json"))?{reason:read(path.join(root,"ordered-retry.json")).reason}:{})}));
  assert.deepEqual(lines,[1,2],result);
  assert.equal(closed.length,2);
  const gap=started[1]-closed[0];
  assert.ok(gap>=60000);
  assert.ok(!fs.existsSync(path.join(root,"compass-retry.json")));
  const traces=fs.readdirSync(path.join(root,"timing")).map(f=>read(path.join(root,"timing",f)));
  assert.equal(traces.length,2);
  assert.ok(traces.every(r=>r.shop===code&&r.trace.length>=5&&r.trace.every(t=>t.requested>=3000&&t.requested<=5000&&t.elapsed>=t.requested)));
  const {notifyHold}=await import("./shop-study-alert.mjs");
  if(blocked){
    assert.equal(result,"hold");
    assert.equal(load("sequence.json").phase,"compass");
    assert.equal(read(path.join(root,"hold")).reason,"doudian_rate_limited");
    let sent=0;
    const send=async text=>{assert.match(text,/原店重试一次/);sent++;return "offline"};
    for(let i=0;i<2;i++)assert.equal(await notifyHold(root,send,Date.now()+120000),"sent");
    assert.equal(sent,1);
    assert.equal(await studyTick(),"hold");
  }else{
    assert.equal(result,"compass-saved");
    assert.equal(load("sequence.json").phase,"learn");
    assert.equal(load(snapshotPath("compass",code,at)).emptyConfirmed,true);
    assert.equal(await notifyHold(root,()=>assert.fail()),"none");
    assert.ok(!fs.existsSync(path.join(root,"alerts")));
  }
  console.log({result,gap,visits:lines.length,paced:traces.flatMap(r=>r.trace).length});
}finally{
  process.chdir(previous);
  process.env.HOME=home;
  fs.rmSync(tmp,{recursive:true,force:true});
}
