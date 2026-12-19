import assert from "node:assert/strict";
import {reviewLabel,matchTitle,reviewKey,eligible} from "./shop-study-quality.mjs";

const image="a".repeat(64);
const line=(text,x,y,w,h,p=0.95)=>({text,x,y,w,h,p});
const lesson={image,study:{headline:"日常防护",subtitle:"便携小巧",points:["轻薄","随身"],scene:"公园",
  layout:"左文右图",style:"生活实景",setting:"户外",cue:"环境呼应",readable:true}};
const left=[line("日常防护",.05,.14,.43,.12),line("便携小巧",.1,.29,.32,.037)];
const right=[line("日常",.64,.1,.26,.13),line("防护",.59,.24,.31,.12),line("便携小巧",.59,.39,.32,.037)];
assert.ok(matchTitle(left,"日常防护").x<.5);
assert.ok(matchTitle(right,"日常防护").x>.5);
assert.equal(reviewLabel(lesson,right).usable,false);
assert.match(reviewLabel(lesson,right).reason,/layout/);
assert.equal(reviewLabel(lesson,left).usable,true);
assert.equal(reviewLabel(lesson,[]).usable,false);
assert.equal(reviewLabel({...lesson,study:{...lesson.study,subtitle:"示例药业有限公司"}},left).usable,false);
assert.equal(reviewLabel(lesson,[line("日常防护",.05,.14,.43,.12,.1)]).usable,false);
assert.equal(eligible(lesson,{...reviewLabel(lesson,left),image:"b".repeat(64)}),false);
assert.equal(eligible(lesson,reviewLabel(lesson,left)),true);
assert.equal(eligible(lesson,undefined),false);
assert.ok(reviewKey(lesson)!==reviewKey({...lesson,study:{...lesson.study,headline:"换图"}}));
const {render}=await import("./shop-study-report.mjs");
const item={code:"02",at:Date.now(),compass:1,rows:[{name:"示例",id:"123",img:"raw",signals:{cardOrders:1},
  created:Date.now(),listed:Date.now(),rank:3}]};
const html=render([item],()=>lesson,Date.now(),()=>reviewLabel(lesson,right));
assert.match(html,/标题位置与版式标注冲突/);
assert.match(html,/暂不使用/);
assert.match(html,/只看成交链接/);
assert.ok(!render([{...item,compass:null}],()=>lesson,Date.now()).includes("<article"));
assert.ok(!html.includes("<script"));
assert.ok(!html.includes("https://"));
if(process.argv.includes("--browser")){
  const {chromium}=await import("playwright");
  const {waitForAnalysis}=await import("../dist/src/browser/analysis-pace.js");
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage();
    await page.route("**/*",request=>request.abort());
    const extra={...item.rows[0],id:"124",signals:{},img:"other"};
    const second={...lesson,image:"b".repeat(64)};
    const body=render([{...item,rows:[...item.rows,extra]}],img=>img==="raw"?lesson:second,
      Date.now(),r=>reviewLabel(r,r===lesson?right:left));
    await page.setContent(body);
    const count=()=>page.locator("article:visible").count();
    assert.equal(await count(),2);
    await waitForAnalysis(page);
    await page.getByLabel("只看成交链接").check();
    assert.equal(await count(),1);
    await waitForAnalysis(page);
    await page.getByLabel("只看标注疑点").check();
    assert.equal(await count(),1);
    assert.match(await page.locator("article:visible").innerText(),/标题位置与版式标注冲突/);
    await waitForAnalysis(page);
    await page.getByLabel("只看成交链接").uncheck();
    assert.equal(await count(),1);
    await page.setViewportSize({width:375,height:800});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    console.log("Local study report filters and mobile layout passed");
  }finally{await browser.close()}
}
console.log("Independent cover OCR and ambiguous label quarantine passed");
