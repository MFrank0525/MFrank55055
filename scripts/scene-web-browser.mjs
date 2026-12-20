import {applyMode,checkMode} from "./teacher-mode.mjs";
import {waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
import fs from "node:fs";
import {fileURLToPath} from "node:url";
import {verifiedListener} from "../dist/src/browser/launch.js";
import {chromium} from "playwright";

export const profile=fileURLToPath(new URL("../data/auto-listing/deepseek-browser-profile",import.meta.url));
export const origin="https://chat.deepseek.com";
export const conversation=url=>/^https:\/\/chat\.deepseek\.com\/a\/chat\/s\/[a-zA-Z0-9_-]+$/.test(url);

// The learning service may only attach to the already-running dedicated Chrome.
// No port scanning, regular Chrome, Doudian profile or browser launch fallback.
function endpoint(){
  try{
    const pid=fs.readlinkSync(profile+"/SingletonLock").match(/-(\d+)$/)?.[1];
    if(!pid)throw Error();
    const [port,channel]=fs.readFileSync(profile+"/DevToolsActivePort","utf8").trim().split("\n");
    if(!/^\d{1,5}$/.test(port)||!/^\/devtools\/browser\/[a-f0-9-]+$/i.test(channel))throw Error();
    if(Number(port)<1 || Number(port)>65535 || verifiedListener(profile,Number(port),0)!==Number(pid))throw Error();
    return "ws://127.0.0.1:"+port+channel;
  }catch{throw Error("browser-unavailable");}
}
export async function withTab(work){
  const address=endpoint();
  const browser=await chromium.connectOverCDP(address,{timeout:6000}).catch(()=>{throw Error("browser-unavailable");});
  try{
    if(endpoint()!==address)throw Error("browser-unavailable");
    const tabs=browser.contexts().flatMap(context=>context.pages()).filter(p=>p.url().startsWith(origin+"/"));
    if(tabs.length!==1)throw Error("expected-one-project-tab");
    const tab=tabs[0];
    tab.on("response",response=>{
      if(response.status()===429 && response.url().startsWith(origin+"/"))throttled.add(tab);
    });
    return await work(tab);
  }finally{
    // connectOverCDP owns only the connection, not the user's Chrome process.
    let timer;
    try{
      await Promise.race([browser.close(),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error("disconnect-timeout")),5000);
      })]);
    }finally{clearTimeout(timer);}
  }
}

const throttled=new WeakSet();
const editor='textarea[placeholder*="DeepSeek"]:visible';
export async function inspect(page,url){
  if([origin+"/sign_in",origin+"/login"].includes(page.url().split("?")[0]))throw Error("login-or-editor");
  if(page.url()!==url)throw Error("wrong-topic");
  const state=await page.evaluate(()=>{
    const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=="hidden";
    const notices=[...document.querySelectorAll('[role=alert], [role=dialog], [class*=toast], [class*=notification], [class*=captcha], iframe[src*=captcha]')].filter(visible);
    const notice=notices.map(n=>n.innerText).join("\n");
    const lines=document.body.innerText.split("\n").map(s=>s.trim());
    const messages=[...document.querySelectorAll(".ds-message")].filter(visible);
    const last=messages.at(-1);
    const text=last?.innerText?.trim()??"";
    // Deep thinking can render a separate markdown block before the final answer.
    const final=last?[...last.querySelectorAll(".ds-markdown")].filter(visible).at(-1):undefined;
    const code=final?.querySelectorAll("pre code");
    const plain=code?.length===1?code[0].textContent:final?.innerText;
    return {
      blocked:notices.some(n=>n.matches('iframe,[class*=captcha],[role=dialog]'))||
        /验证|频繁|繁忙|稍后再试|登录|网络异常/.test(notice)||
        lines.some(l=>/^(?:请完成安全验证|请拖动滑块|操作过于频繁|请求过于频繁|系统繁忙|服务器繁忙|验证码登录|登录或注册)/.test(l)),
      signed:!!document.querySelector('a[href*="/a/chat/s/"]'),
      generating:!!document.querySelector('[aria-label*="停止生成"],[aria-label="Stop generating"],[class*="loading--active"]'),
      count:messages.length, last:text.slice(-12000),
      previous:messages.at(-2)?.innerText?.trim()?.slice(-12000)??"",
      replyText:plain?.trim()?.slice(0,12000),
      answer:!!final
    };
  });
  if(throttled.has(page)||state.blocked)throw Error("platform-hold");
  if(!state.signed || await page.locator(editor).count()!==1)throw Error("login-or-editor");
  if(page.url()!==url)throw Error("wrong-topic");
  return state;
}

// Explicit recovery only. Do not navigate away from another chat or an unfinished draft.
export async function restoreTopic(page,url){
  if(!conversation(url))throw Error("invalid-binding");
  if(page.url()===url){await inspect(page,url);return "already-bound";}
  const home=origin+"/";
  const entry=page.locator('a[href="'+new URL(url).pathname+'"]');
  const check=async()=>{
    if(page.url()!==home)throw Error("wrong-topic");
    const state=await inspect(page,home);
    if(state.generating||state.count||await page.locator(editor).inputValue()!=="")throw Error("draft-present");
    if(await page.locator('input[type=file]').evaluateAll(items=>items.some(e=>e.files?.length)) ||
      await page.locator('[class*="attachment"]:visible,[class*="file-card"]:visible').count())throw Error("draft-present");
    if(await entry.count()!==1||!await entry.isVisible()||await entry.getAttribute("target")==="_blank")
      throw Error("topic-not-unique");
  };
  await check();
  await waitForAnalysis(page,"restore");
  await check();
  await entry.click({timeout:4000});
  await page.waitForURL(url,{timeout:10000});
  await page.locator(".ds-message").last().waitFor({state:"visible",timeout:10000});
  await inspect(page,url);
  return "restored";
}

// Input and submission are two distinct stages. Allow the page to settle,
// then recheck the exact draft, topic and last message before sending once.
export async function submit(page,url,prompt,expected,beforeSend,plan,draftState={}){
  const input=page.locator(editor);
  const check=async draft=>{
    const now=await inspect(page,url);
    if(now.generating||now.count!==expected.count||now.last!==expected.last)throw Error("page-changed");
    if(await input.inputValue()!==draft||await page.locator('input[type=file]').evaluateAll(items=>items.some(e=>e.files?.length))||
      await page.locator('[class*="attachment"]:visible,[class*="file-card"]:visible').count())throw Error("draft-changed");
  };
  const original=draftState.resumeDraft?prompt:"";
  await check(original);
  const modes=plan?(await import("./teacher-mode-controls.mjs")).controls(page,()=>check(original)):null;
  if(draftState.resumeDraft){
    // Never fill again, switch modes or alter a recovered draft.
    if(plan)await checkMode(plan,modes);
  }else{
    if(plan)await applyMode(plan,modes);
    await waitForAnalysis(page,"input");
    await check("");
    if(plan)await checkMode(plan,modes);
    draftState.guard?.();
    await input.fill(prompt,{timeout:5000});
    if(await input.inputValue()!==prompt)throw Error("draft-changed");
    draftState.filled?.();
  }
  draftState.guard?.();
  await waitForAnalysis(page,"submit");
  await check(prompt);
  if(page.url()!==url)throw Error("wrong-topic");
  const selected=plan?await checkMode(plan,{...modes,guard:()=>check(prompt)}):undefined;
  beforeSend(selected);
  await input.press("Enter",{timeout:5000});
  await page.waitForTimeout(1800);
  if(throttled.has(page))throw Error("platform-hold");
}
