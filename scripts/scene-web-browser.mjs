import fs from "node:fs";
import {fileURLToPath} from "node:url";
import {execFileSync} from "node:child_process";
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
    const args=execFileSync("/bin/ps",["-p",pid,"-o","command="],{encoding:"utf8",timeout:3000}).trim().split(/\s+/);
    if(!args.includes("--user-data-dir="+profile)||!args.includes("--remote-debugging-address=127.0.0.1")||
       !args.includes("--remote-debugging-port=0"))throw Error();
    const [port,channel]=fs.readFileSync(profile+"/DevToolsActivePort","utf8").trim().split("\n");
    if(!/^\d{1,5}$/.test(port)||!/^\/devtools\/browser\/[a-f0-9-]+$/i.test(channel))throw Error();
    return "ws://127.0.0.1:"+port+channel;
  }catch{throw Error("browser-unavailable");}
}
export async function withTab(work){
  const browser=await chromium.connectOverCDP(endpoint(),{timeout:6000}).catch(()=>{throw Error("browser-unavailable");});
  try{
    const tabs=browser.contexts().flatMap(context=>context.pages()).filter(p=>p.url().startsWith(origin+"/"));
    if(tabs.length!==1)throw Error("expected-one-project-tab");
    const tab=tabs[0];
    tab.on("response",response=>{
      if(response.status()===429 && response.url().startsWith(origin+"/"))throttled.add(tab);
    });
    return await work(tab);
  }finally{
    // connectOverCDP owns only the connection, not the user's Chrome process.
    await browser.close();
  }
}

const throttled=new WeakSet();
const editor='textarea[placeholder*="DeepSeek"]:visible';
export async function inspect(page,url){
  if(page.url()!==url)throw Error("wrong-topic");
  const state=await page.evaluate(()=>{
    const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=="hidden";
    const notices=[...document.querySelectorAll('[role=alert], [role=dialog], [class*=toast], [class*=notification], [class*=captcha], iframe[src*=captcha]')].filter(visible);
    const notice=notices.map(n=>n.innerText).join("\n");
    const lines=document.body.innerText.split("\n").map(s=>s.trim());
    const messages=[...document.querySelectorAll(".ds-message")].filter(visible);
    const last=messages.at(-1);
    const text=last?.innerText?.trim()??"";
    const code=last?.querySelectorAll(".ds-markdown pre code");
    const plain=code?.length===1?code[0].textContent:last?.querySelector(".ds-markdown")?.innerText;
    return {
      blocked:notices.some(n=>n.matches('iframe,[class*=captcha],[role=dialog]'))||
        /验证|频繁|繁忙|稍后再试|登录|网络异常/.test(notice)||
        lines.some(l=>/^(?:请完成安全验证|请拖动滑块|操作过于频繁|请求过于频繁|系统繁忙|服务器繁忙|验证码登录|登录或注册)/.test(l)),
      signed:!!document.querySelector('a[href*="/a/chat/s/"]'),
      generating:!!document.querySelector('[aria-label*="停止生成"],[aria-label="Stop generating"],[class*="loading--active"]'),
      count:messages.length, last:text.slice(-12000),
      previous:messages.at(-2)?.innerText?.trim()?.slice(-12000)??"",
      replyText:plain?.trim()?.slice(0,12000),
      answer:!!last?.querySelector(".ds-markdown")
    };
  });
  if(throttled.has(page)||state.blocked)throw Error("platform-hold");
  if(!state.signed || await page.locator(editor).count()!==1)throw Error("login-or-editor");
  if(page.url()!==url)throw Error("wrong-topic");
  return state;
}

// Input and submission are two distinct stages. Allow the page to settle,
// then recheck the exact draft, topic and last message before sending once.
export async function submit(page,url,prompt,expected,beforeSend){
  const input=page.locator(editor);
  const check=async draft=>{
    const now=await inspect(page,url);
    if(now.generating||now.count!==expected.count||now.last!==expected.last)throw Error("page-changed");
    if(await input.inputValue()!==draft)throw Error("draft-changed");
  };
  await check("");
  await page.waitForTimeout(1500);
  await check("");
  await input.fill(prompt,{timeout:5000});
  await page.waitForTimeout(3500);
  await check(prompt);
  if(page.url()!==url)throw Error("wrong-topic");
  beforeSend();
  await input.press("Enter",{timeout:5000});
  await page.waitForTimeout(1800);
  if(throttled.has(page))throw Error("platform-hold");
}
