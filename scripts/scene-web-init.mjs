import fs from "node:fs";
import path from "node:path";
import {library} from "../dist/src/autolist/scene-learning.js";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {teacherMode} from "./teacher-mode.mjs";
import {origin,conversation,withTab,inspect,submit} from "./scene-web-browser.mjs";

const prompt="抖店电商主图场景规划专用话题。今后请在本话题逐款分析商品，每次只用当轮商品事实，不混用以前的商品。只规划五个真实、差异化、能体现消费者购买动机的生活场景，商品始终是视觉焦点，环境克制。不要生成主标题、副标题、卖点文字或排版，不要承诺疗效。每次严格按当轮关联码和格式回答。本轮仅建立话题，请只回复“场景规划已就绪”。";
const dir=path.join(library,"web-teacher");
const binding=path.join(dir,"topic.json");
const started=path.join(dir,"initializing");
fs.mkdirSync(dir,{recursive:true,mode:0o700});
if(fs.existsSync(binding))throw Error("already-bound");
await withTab(async page=>{
  if(!fs.existsSync(started)){
    const state=await inspect(page,origin+"/");
    if(state.count!==0)throw Error("not-blank");
    fs.writeFileSync(started,"preparing",{flag:"wx",mode:0o600});
    await submit(page,origin+"/",prompt,state,()=>fs.writeFileSync(started,"sent-or-uncertain"),teacherMode("format"));
  }
  await page.waitForURL(url=>conversation(url.href),{timeout:45000,waitUntil:"commit"});
  const url=page.url();
  for(let i=0;i<40;i++){
    await page.waitForTimeout(3000);
    const s=await inspect(page,url);
    if(s.previous===prompt && s.answer && !s.generating && /^场景规划已就绪[。！!]*$/.test(s.last)){
      atomicWriteJson(binding,{url,created:new Date().toISOString()});
      console.log("bound",await page.title());
      return;
    }
    if(i===3)console.log("response state",s.count,s.answer,s.generating,s.previous===prompt,s.last.slice(-32));
  }
  throw Error("initialization-unconfirmed");
});
