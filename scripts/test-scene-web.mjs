import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {chromium} from "playwright";
import {saveCase} from "../dist/src/autolist/scene-learning.js";
import {queueQuestion,webDirectory} from "../dist/src/autolist/scene-web-queue.js";
import {teacherRequest} from "../dist/src/autolist/scene-lesson-action.js";
import {queueCounts} from "../dist/src/autolist/scene-queue-action.js";
import {LOCAL_QWEN_SCENE_PLANNER_VERSION as version,LOCAL_QWEN_SCENE_MODEL as model} from "../dist/src/autolist/qwen-scene-planner.js";
import {conversation,inspect,submit,restoreTopic,origin} from "./scene-web-browser.mjs";
import {webTick,webStatus,decodeReply} from "./scene-web.mjs";
import {queueExam} from "./commerce-teacher.mjs";

const root=fs.mkdtempSync(path.join(os.tmpdir(),"scene-web-"));
const url="https://chat.deepseek.com/a/chat/s/fixture";
const dir=webDirectory(root);
const c={version,model,product:"护理样品",task:"日常护理",record:"record",batch:"batch",revision:"rev",taskId:"production"};
const scenes=["office","beach","home-care","sports","travel-transit"].map((name,i)=>
  name+"|午后室外休息|柔和自然光线|抬手擦拭汗水|清新平和"+i);
let clock=1000,sends=0,connections=0;
let snapshot={count:2,last:"场景规划已就绪",previous:"说明",answer:true};
const io={now:()=>clock,withTab:async work=>{connections++;return work({});},inspect:async()=>snapshot,
  submit:async(page,address,prompt,state,commit)=>{assert.equal(address,url);commit();sends++;}};
const run=()=>webTick(root,io);

// All queue transitions below use isolated files and a fake transport.
async function checkPairs(mode){
  const base=path.join(root,mode);
  let now=10000,view={last:"ready",previous:"intro",answer:true};
  const sent=[];
  function add(letter,kind="commerce"){
    const exam={key:letter.repeat(64),ticket:letter.repeat(24),prompt:"question "+letter};
    queueExam(base,exam,now++,kind);
    return exam;
  }
  const pair=add("a","scene-pair");
  fs.writeFileSync(path.join(webDirectory(base),"topic.json"),JSON.stringify({url}));
  const fake={now:()=>now,withTab:async work=>work({}),
    inspect:async()=>view,submit:async(p,u,q,s,commit)=>{commit();sent.push(q)},
    specialty:j=>({ticket:j.ticket,prompt:"question "+j.ticket[0],receive:()=>"receipt"}),
    scenePair:()=>({...pair,receive:()=>{
      if(mode==="platform-text"||mode==="bad-length")return null;
      throw Error("invalid-reply");
    }})};
  const tick=(overrides={})=>webTick(base,{...fake,...overrides});
  const disconnected={withTab:async()=>{throw Error("browser-unavailable")}};
  if(["platform-hold","wrong-topic","browser-unavailable"].includes(mode)){
    assert.equal(await tick({inspect:async()=>{throw Error(mode)}}),"held");
    add("b");
    assert.equal(await tick(),"held");
    assert.deepEqual(webStatus(base).holds,[mode]);
    assert.deepEqual(sent,[]);
    return;
  }
  if(mode==="backoff"){
    for(let i=0;i<5;i++){
      assert.equal(await tick(disconnected),"backoff");
      if(i<4)now+=901000;
    }
    assert.equal(await tick(),"backoff");
    const formal=add("b");
    assert.equal(await tick(),"waiting");
    assert.deepEqual(sent,[formal.prompt]);
    view={previous:formal.prompt,last:"done",answer:true};
    assert.equal(await tick(),"settling");
    now+=5001;
    assert.equal(await tick(),"received");
    assert.equal(await tick(),"backoff");
    now+=901000;
  }
  assert.equal(await tick(),"waiting");
  assert.equal(sent.at(-1),pair.prompt);
  const next=add("c");
  assert.equal(await tick(disconnected),"backoff");
  assert.equal(await tick(),"backoff");
  now+=60001;
  const ticket=mode==="wrong-ticket"?next.ticket:pair.ticket;
  const votes=mode==="platform-text"?["请完成安全验证"]:["??"];
  const last=mode==="backoff"?'{"ticket":"'+ticket+'","votes":["AB","A B".replace(" ","")]}':JSON.stringify({ticket,votes});
  view={previous:pair.prompt,last,answer:true};
  assert.equal(await tick(),"settling");
  now+=5001;
  if(mode==="wrong-ticket"||mode==="platform-text"){
    assert.equal(await tick(),"held");
    assert.equal(await tick(),"held");
    assert.deepEqual(webStatus(base).holds,["invalid-reply"]);
    assert.deepEqual(sent,[pair.prompt]);
  }else{
    assert.equal(await tick(),"rejected");
    assert.equal(webStatus(base).rejected,1);
    assert.equal(await tick(),"waiting");
    assert.equal(sent.at(-1),next.prompt);
    assert.equal(sent.filter(s=>s===pair.prompt).length,1);
  }
}
for(const mode of ["backoff","bad-length","wrong-ticket","platform-text","platform-hold","wrong-topic","browser-unavailable"])
  await checkPairs(mode);
const browser=await chromium.launch({headless:true});
try{
  assert.equal(await run(),"idle");
  assert.equal(connections,0);
  assert.throws(()=>queueQuestion(root,saveCase(root,{...c,taskId:"trial-1"})),/not-production/);
  const id=saveCase(root,c);
  const key=queueQuestion(root,id);
  assert.equal(queueQuestion(root,saveCase(root,{...c,taskId:"other",batch:"other"})),key);
  assert.equal(await run(),"unbound");
  assert.equal(connections,0);
  fs.writeFileSync(path.join(dir,"topic.json"),JSON.stringify({url}));
  const {ticket,prompt}=teacherRequest(root,id);
  const output=JSON.stringify({ticket,scenes});
  assert.throws(()=>decodeReply(output,"different"));
  assert.throws(()=>decodeReply(JSON.stringify({ticket,scenes:scenes.slice(1)}),ticket));
  const down={...io,withTab:async()=>{throw Error("browser-unavailable");}};
  assert.equal(await webTick(root,down),"backoff");
  assert.equal(await run(),"backoff");
  assert.equal(sends,0);
  clock+=60001;
  let restores=0;
  const home={...io,withTab:async work=>work({url:()=>origin+"/"}),restoreTopic:async(p,u)=>{assert.equal(u,url);restores++;}};
  assert.equal(await webTick(root,home),"restored");
  assert.equal(restores,1);
  assert.equal(sends,0);
  assert.equal(await run(),"waiting");
  assert.equal(await webTick(root,down),"backoff");
  assert.equal(await run(),"backoff");
  assert.equal(sends,1);
  clock+=60001;
  assert.equal(await run(),"waiting");
  snapshot={last:prompt,previous:"说明",answer:false};
  assert.equal(await run(),"waiting");
  snapshot={previous:prompt,last:"partial",answer:true,generating:true};
  assert.equal(await run(),"waiting");
  snapshot={previous:prompt,last:output,answer:true};
  assert.equal(await run(),"settling");
  clock+=6000;
  assert.equal(await run(),"received");
  assert.equal(queueCounts(root).pending,1);
  assert.equal(await run(),"idle");
  assert.equal(sends,1);
  queueQuestion(root,saveCase(root,{...c,revision:"new"}));
  const uncertain={...io,submit:async(p,u,q,s,commit)=>{commit();throw Error("lost acknowledgement");}};
  assert.equal(await webTick(root,uncertain),"held");
  const before=connections;
  assert.equal(await run(),"held");
  assert.equal(before,connections);
  assert.deepEqual(webStatus(root).holds,["unconfirmed"]);
  assert.equal(sends,1);
  assert.equal(conversation(url+"?next=something"),false);
  assert.equal(conversation(url.replace(".com/",".com.invalid/")),false);

  // Local fixture only. No user profile, live chat, paid generation or browser navigation by the service.
  const page=await browser.newPage();
  await page.route("**/*",r=>r.fulfill({contentType:"text/html; charset=utf-8",body:`
    <a href="/a/chat/s/fixture">topic</a>
    <div class="ds-message">intro</div><div class="ds-message"><div class="ds-markdown">ready</div></div>
    <section>
      <textarea placeholder="DeepSeek"></textarea>
      <div tabindex="0" aria-pressed="false"><span>深度思考</span></div>
      <div tabindex="0" aria-pressed="true"><span>智能搜索</span></div>
    </section>
    <script>document.querySelectorAll("[aria-pressed]").forEach(e=>e.onclick=()=>{
      e.setAttribute("aria-pressed",String(e.getAttribute("aria-pressed")!=="true"));
      document.body.dataset.switches=(document.body.dataset.switches||"")+e.textContent.trim();
    })</script>
    <script>document.querySelector("textarea").onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();document.body.dataset.sent="yes"}}</script>
  `}));
  await page.goto(url);
  assert.equal(await restoreTopic(page,url),"already-bound");
  await assert.rejects(restoreTopic(page,url+"x"),/wrong-topic/);
  await page.goto(origin+"/");
  await page.locator(".ds-message").evaluateAll(items=>items.forEach(e=>e.remove()));
  await page.locator("textarea").fill("manual draft");
  await assert.rejects(restoreTopic(page,url),/draft-present/);
  assert.equal(page.url(),origin+"/");
  await page.locator("textarea").fill("");
  assert.equal(await restoreTopic(page,url),"restored");
  assert.equal(page.url(),url);
  const prior=await inspect(page,url);
  await assert.rejects(inspect(page,url+"x"),/wrong-topic/);
  await page.locator("textarea").fill("manual");
  await assert.rejects(submit(page,url,prompt,prior,()=>assert.fail()),/draft-changed/);
  await page.locator("textarea").fill("");
  await page.evaluate(()=>document.querySelector("textarea").addEventListener("input",e=>e.target.value="manual edit",{once:true}));
  await assert.rejects(submit(page,url,prompt,prior,()=>assert.fail()),/draft-changed/);
  assert.equal(await page.locator("body").getAttribute("data-sent"),null);
  await page.locator("textarea").fill("");
  let committed=0;
  assert.deepEqual(await page.locator("[aria-pressed]").allTextContents(),["深度思考","智能搜索"]);
  const mode={task:"scene-design",thinking:true,search:false};
  await submit(page,url,prompt,prior,actual=>{assert.deepEqual(actual,mode);committed++},mode);
  assert.equal(await page.locator("body").getAttribute("data-switches"),"智能搜索深度思考");
  assert.deepEqual(await page.locator("[aria-pressed]").evaluateAll(b=>b.map(e=>e.ariaPressed)),["true","false"]);
  assert.equal(committed,1);
  assert.equal(await page.locator("body").getAttribute("data-sent"),"yes");
  await page.evaluate(()=>document.body.insertAdjacentHTML("beforeend",'<div role="alert">请求过于频繁</div>'));
  await assert.rejects(inspect(page,url),/platform-hold/);
  console.log("Fixed DeepSeek topic, draft review, durable dispatch and local reply queue tests passed");
}finally{await browser.close();fs.rmSync(root,{recursive:true,force:true});}
