// Only display the existing DeepSeek tab. Resuming needs an explicit user action
// and a clean inspection of the bound conversation. No navigation or submit here.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {analysisDelay} from "../dist/src/browser/analysis-pace.js";
import {acquireBrowserProfileLease,releaseBrowserProfileLease} from "../dist/src/browser/profile-lease.js";
import {digest,library} from "../dist/src/autolist/scene-learning.js";
import {webDirectory} from "../dist/src/autolist/scene-web-queue.js";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {active,busy,root,background} from "./shop-study-collect.mjs";
import {webJobs,binding} from "./scene-web.mjs";
import {origin,profile,withTab,inspect} from "./scene-web-browser.mjs";
import {presentPage} from "./study-focus.mjs";

export function installTeacherReview(dir=root){
  const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
  const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
  for(const [name,action] of [["显示DeepSeek提示","show"],["验证后继续DeepSeek","resume"]]){
    const file=path.join(dir,name+".command");
    const text=["#!/bin/zsh","set -e","cd "+quote(repo),quote(process.execPath)+" scripts/teacher-review.mjs "+action,""].join("\n");
    if(fs.existsSync(file)){
      if(!fs.lstatSync(file).isFile()||fs.readFileSync(file,"utf8")!==text)throw Error("Local command changed");
    }else fs.writeFileSync(file,text,{flag:"wx",mode:0o700});
  }
}
const defaults={
  now:Date.now,withTab,
  show(page,signal){
    const pid=Number(fs.readlinkSync(path.join(profile,"SingletonLock")).match(/-(\d+)$/)?.[1]);
    return presentPage(page,{pid,signal});
  },
  async confirm(page,url,job,signal){
    await delay(analysisDelay(),undefined,{signal});
    const state=await inspect(page,url);
    if(!state.signed||await page.locator('textarea[placeholder*="DeepSeek"]:visible').inputValue()!=="")return false;
    if(!job.attempted)return !!state.answer&&!state.generating;
    return !!job.ticket&&[state.last,state.previous].some(text=>text.includes(job.ticket));
  }
};
export async function handleTeacher(base,action,signal,io=defaults){
  const dir=webDirectory(base);
  const stopped=()=>signal?.aborted||fs.existsSync(path.join(dir,"pause"));
  if(stopped())return "paused";
  const lease={leaseFile:path.join(dir,"owner.json")};
  acquireBrowserProfileLease(lease);
  try{
    const jobs=webJobs(base).filter(j=>["held","waiting"].includes(j.phase));
    const job=jobs[0];
    if(jobs.length!==1||job.phase!=="held"||!["platform-hold","login-or-editor","mode-unavailable"].includes(job.reason))return "idle";
    const url=binding(base);
    if(!url||job.topic&&digest(url)!==job.topic)return "different";
    const prior=job.display?.heldAt===job.heldAt?job.display:null;
    if(action==="display"&&prior){
      if(prior.shown)return "shown";
      if(prior.tries>=3||io.now()<prior.at+60000*prior.tries)return "deferred";
    }
    const file=path.join(dir,"questions",job.key+".json");
    let ok=false;
    try{
      ok=await io.withTab(async page=>{
        if(stopped())return false;
        if(action==="resume")return page.url()===url&&await io.confirm(page,url,job,signal);
        if(page.url()!==url&&![origin+"/",origin+"/sign_in",origin+"/login"].includes(page.url().split("?")[0]))return false;
        return (await io.show(page,signal)).shown;
      });
    }catch{}
    if(stopped())return "paused";
    if(action==="resume"){
      if(!ok)return "blocked";
      const phase=job.attempted?"waiting":"ready";
      atomicWriteJson(file,{...job,phase,reason:null,connectionFailures:0,retryAt:0,resumeTime:io.now()});
      return phase;
    }
    const display={heldAt:job.heldAt,at:io.now(),shown:ok===true,tries:(prior?.tries??0)+1};
    atomicWriteJson(file,{...job,display});
    return ok?"shown":"unavailable";
  }finally{releaseBrowserProfileLease(lease)}
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const action=process.argv[2];
  if(action==="install")installTeacherReview();
  else{
    if(!["show","resume"].includes(action))throw Error("show | resume | install");
    console.log("等待学习窗口空闲，保留原问题。");
    for(let i=0;i<360&&active()&&!busy();i++)await delay(2000);
    const status=active()||busy()?"busy":await background(s=>handleTeacher(library,action,s),40000);
    console.log(({shown:"已显示原页面。",waiting:"已恢复核对原答卷，不会重新发送。",ready:"已解除本条暂停。",idle:"没有待处理的老师提示。",
      busy:"正在工作，请稍后再试。",blocked:"请确认已处理提示，原问题仍在原话题中，输入框为空。",paused:"保留手动暂停。"}[status])??"无法确认原页面。仍保留暂停记录。");
  }
}
