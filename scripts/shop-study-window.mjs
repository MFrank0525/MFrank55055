// Own only the dedicated study profile. Disconnecting leaves a real, actionable
// challenge in Chrome even after the one-pass scheduler exits.
import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";
import {chromium} from "playwright";
import {resolveBrowserExecutable,verifiedListener} from "../dist/src/browser/launch.js";
import {observeDoudianAccess} from "../dist/src/browser/doudian-access-action.js";
import {authenticatedChooser} from "./shop-study-target.mjs";
import {waitForAnalysis} from "../dist/src/browser/analysis-pace.js";

const profile=path.resolve("data/shop-study-profile");
const lock=path.join(profile,"SingletonLock");
const running=()=>!!fs.lstatSync(lock,{throwIfNoEntry:false});
const challenge="doudian_verification_required",limited="doudian_rate_limited",login="login required";
const compass=p=>p.url().startsWith("https://compass.jinritemai.com/");
const trusted=p=>/^https:\/\/(?:[\w-]+\.)*(?:jinritemai|douyin)\.com\//i.test(p.url());
export const canClose=pages=>pages.every(p=>trusted(p)||p.url()==="about:blank");

export function shopEndpoint(link,active,owner){
  const pid=Number(link.match(/-(\d+)$/)?.[1]);
  const [port,channel,extra]=active.trim().split(/\r?\n/);
  if(!Number.isSafeInteger(pid)||pid<2||!/^\d{1,5}$/.test(port)||+port<1||+port>65535||extra!==undefined||
    !/^\/devtools\/browser\/[a-f0-9-]+$/i.test(channel)||owner(+port,0)!==pid)throw Error("unverified study browser");
  return {pid,url:"ws://127.0.0.1:"+port+channel};
}
function endpoint(){
  return shopEndpoint(fs.readlinkSync(lock),fs.readFileSync(path.join(profile,"DevToolsActivePort"),"utf8"),
    (port,arg)=>verifiedListener(profile,port,arg));
}
async function attach(info){
  const browser=await chromium.connectOverCDP(info.url,{timeout:9000});
  const owned=()=>{const current=endpoint();return current.pid===info.pid&&current.url===info.url};
  try{
    const [context,extra]=browser.contexts();
    if(!owned()||!context||extra)throw Error("study owner changed");
    // Browser.close on a CDP connection is a detach. Explicitly quit only a
    // still-owned, finished study window, never a foreign or manual window.
    async function close(keep=false){
      try{
        if(keep)return true;
        if(!canClose(context.pages())||!owned())return false;
        const session=await browser.newBrowserCDPSession();
        if(!owned())return false;
        await session.send("Browser.close").catch(()=>{});
        for(let i=0;i<50&&running();i++)await delay(100);
        return !running();
      }catch{return !running()}
      finally{await browser.close().catch(()=>{})}
    }
    return {context,pid:info.pid,close};
  }catch(err){await browser.close().catch(()=>{});throw err}
}
export async function openStudyWindow(signal){
  signal.throwIfAborted();
  if(running())throw Error("study browser already open");
  const app=resolveBrowserExecutable().match(/^(.+\.app)\/Contents\/MacOS\//)?.[1];
  if(!app||process.platform!=="darwin")throw Error("study browser requires macOS Chrome");
  // Launch hidden without stealing focus. Only a manual intervention shows it.
  execFileSync("/usr/bin/open",["-n","-g","-j","-a",app,"--args","--user-data-dir="+profile,
    "--remote-debugging-port=0","--remote-debugging-address=127.0.0.1","--no-first-run",
    "--no-default-browser-check","--window-size=1650,950","--disable-background-mode",
    "--disable-backgrounding-occluded-windows","--disable-renderer-backgrounding","about:blank"],{timeout:12000});
  let info;
  for(let i=0;i<75&&!info;i++){
    await delay(200);
    try{info=endpoint()}catch{}
  }
  if(!info)throw Error("unverified study browser");
  const visit=await attach(info);
  const pages=visit.context.pages();
  if(pages.length!==1||pages[0].url()!=="about:blank"||signal.aborted){
    await visit.close(!signal.aborted);
    signal.throwIfAborted();
    throw Error("unexpected study window");
  }
  return visit;
}
export async function retainedStudyWindow(event){
  if(!running())return;
  const info=endpoint();
  if(!event.display?.retained||info.pid!==event.display.pid)throw Error("学习窗口来源已变化，原断点仍保留。");
  return attach(info);
}

export async function pickPrompt(pages,onCompass,observe=observeDoudianAccess){
  const available=pages.filter(p=>!p.isClosed()&&trusted(p)).reverse();
  let best;
  for(const p of available){
    let probe;
    try{probe=await observe(p)}catch{probe={}}
    const code=probe.code??(new URL(p.url()).pathname.includes("/login")&&!await authenticatedChooser(p)?login:undefined);
    const visible=!!code&&probe.source!=="unconfirmed-element";
    const score=(code===challenge?30:code===login?20:code===limited?10:0)+Number(visible)*2+Number(compass(p)===onCompass);
    if(!best||score>best.score)best={page:p,code,visible,score};
  }
  return best??{};
}
export function policy(reason,onCompass,retry,observed){
  // Only a response-level Compass limit with no on-screen prompt can
  // enter the one-minute retry. Visible warnings belong to the operator.
  if(observed||[challenge,login,"compass_permission_denied"].includes(reason))return "hold";
  if(retry)return "hold";
  if(reason===limited)return onCompass?"cooldown":"hold";
  return "close";
}
export async function presentShop(prompt,pid,signal,show){
  const display={pid,shown:false,retained:!!pid,visible:!!prompt.visible};
  if(!prompt.page)return display;
  try{
    show??=(await import("./study-focus.mjs")).presentPage;
    display.shown=(await show(prompt.page,{pid,signal})).shown===true;
  }catch{}
  return display;
}

// Explicit manual recovery. Inspect existing tabs only. Never reload a challenge.
export async function waitForClear(context,signal,wait=waitForAnalysis,observe=observeDoudianAccess){
  for(;;){
    signal.throwIfAborted();
    const pages=context.pages();
    if(!pages.length||!canClose(pages))throw Error("请保留学习专用窗口，暂停记录未变更。");
    const {code,page}=await pickPrompt(pages,true,observe);
    if(!page)throw Error("学习窗口尚未就绪。");
    if(!code)return;
    await wait(page,"manual-verification");
  }
}
