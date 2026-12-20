// Verification notices use only the listing gateway's confirmed command conversation.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {parseEnv} from "./hermes-channel-doctor.mjs";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {acquireBrowserProfileLease,releaseBrowserProfileLease} from "../dist/src/browser/profile-lease.js";

const root=path.join(os.homedir(),"MFrank55055-commerce");
const profile=path.join(os.homedir(),".hermes/profiles/doudian-listing");
const target=path.join(root,"feishu-target.json");
const read=file=>JSON.parse(fs.readFileSync(file,"utf8"));
const digest=text=>createHash("sha256").update(text).digest("hex");
const eventId=h=>digest(JSON.stringify([h.code,h.kind,h.at,h.reason]));
const types={catalog:"商品管理",compass:"电商罗盘",learn:"主图读取"};
const reasons=new Map([
  ["doudian_verification_required","检测到安全验证信号，请在电脑上核对并按平台提示完成验证。"],
  ["doudian_rate_limited","平台提示操作频繁，请先按平台说明等待，确认限制解除后再处理。"],
  ["compass_permission_denied","罗盘提示访问权限不足，已暂停。请在原窗口核对账号与报表权限。"],
  ["compass_retry_failed","仍未能核实原店的商品卡报表，请在电脑上核对罗盘。"],
  ["image rate limited","平台限制了图片请求，请确认限制解除后再处理。"],
  ["login required","学习专用窗口需要重新登录，请在电脑上完成登录。"]
]);
const teacherReasons=new Set(["platform-hold","login-or-editor","mode-unavailable"]);
function displayLine(h){
  if(h.display?.shown===true)return h.display.visible===false?"已将对应页面调到前台，未确认有可见弹窗。":"已将原页面调到前台，请在该窗口处理。";
  if(h.display?.retained)return "已保留原窗口，未能确认它在前台。";
  return h.reason==="image rate limited"?"图片请求受限，接口没有交互页面。":"未能确认原页面在前台。";
}
export function messageFor(h){
  if(h?.kind==="teacher"&&teacherReasons.has(h.reason)&&Number.isSafeInteger(h.at)){
    const detail=h.reason==="mode-unavailable"?"未能确认本题要求的思考和搜索模式，尚未提交。":h.reason==="platform-hold"?"出现验证、限流或弹窗提示，请按平台提示处理。":"请检查专用窗口的登录和输入框状态。";
    return ["DeepSeek 主图评审已暂停",new Date(h.at).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false}),
      detail,displayLine(h),"若未看到窗口，请在个人目录 MFrank55055-commerce 中双击「显示DeepSeek提示.command」。处理后双击「验证后继续DeepSeek.command」。","本机学习继续，未获评审的专项权重不能上线。请保留原话题，不要重复发送问题或在飞书发送密码和验证码。"].join("\n");
  }
  if(!/^(0[1-9]|1\d|20)$/.test(h?.code)||!Object.hasOwn(types,h.kind)||!Number.isSafeInteger(h.at)||!reasons.has(h.reason))return;
  const time=new Date(h.at).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false});
  const retry=h.kind==="compass"&&h.compassRetry?
    (h.interrupted?"罗盘限流后，原店重试中断，已停止自动访问。":"罗盘限流后已关闭学习窗口，等待至少一分钟并在原店重试一次。"):"";
  const report=h.kind==="compass"&&h.reason==="doudian_rate_limited"?
    ({["product-card-list"]:"商品列表的商品卡请求受限。",["product-list"]:"商品列表请求受限。",["other-compass"]:"罗盘有接口受限，无法据此判断商品卡表格是否有数据。"}[h.scope]??""):"";
  return ["抖店主图学习已暂停",h.code+" 店 · "+types[h.kind]+" · "+time,retry+report+reasons.get(h.reason),
    displayLine(h),h.reason==="login required"&&h.display?.retained?
      "在原学习窗口扫码后保留窗口。空闲时将自动选择 "+h.code+" 店并续学。若未恢复，可在个人目录 MFrank55055-commerce 中双击「核对店铺并继续.command」。":
      "这是独立的学习窗口。请在 Mac 个人目录的 MFrank55055-commerce 文件夹中双击「核对店铺并继续.command」。",
    "保留当前店序。完成后系统会核对同一家店。不要在飞书发送验证码或密码。"].join("\n");
}
export function recoverable(h,state,now=Date.now()){
  return !!messageFor(h)&&h.code===state.code&&(h.kind===state.phase||h.kind==="compass"&&state.phase==="catalog")&&
    (!h.reason.includes("limited")||now>=(h.next??h.at+900000));
}
export function originMatches(origin,item){
  return origin?.platform==="feishu"&&/^oc_[a-f0-9]{32}$/i.test(origin.chat_id)&&/^om_[a-z0-9]{32}$/i.test(origin.reply_to_message_id)&&
    item?.chat_id===origin.chat_id&&item.message_id===origin.reply_to_message_id&&!item.deleted;
}
export function receiptValid(origin,item){
  return /^om_[a-z0-9]{32}$/i.test(item?.message_id)&&item.message_id!==origin.reply_to_message_id&&item.chat_id===origin.chat_id;
}
async function api(route,token,content){
  const res=await fetch("https://open.feishu.cn/open-apis/"+route,{
    method:content?"POST":"GET",redirect:"error",signal:AbortSignal.timeout(12000),
    headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},
    body:content?JSON.stringify(content):undefined
  });
  const result=await res.json();
  if(!res.ok||result.code!==0)throw Error("Feishu request failed "+(Number(result.code)||res.status));
  return result;
}
async function verifiedRoute(bind=false){
  const env=parseEnv(fs.readFileSync(path.join(profile,".env"),"utf8"));
  if(!env.FEISHU_APP_ID||!env.FEISHU_APP_SECRET)throw Error("Missing listing channel");
  const origin=read("data/auto-listing/control/hermes-watchdog-origin.json");
  const match=digest(JSON.stringify([env.FEISHU_APP_ID,origin.chat_id,origin.thread_id??null]));
  if(!bind&&read(target).match!==match)throw Error("Changed recipient");
  if(!originMatches(origin,{chat_id:origin.chat_id,message_id:origin.reply_to_message_id}))throw Error("Missing command origin");
  const auth=await api("auth/v3/tenant_access_token/internal",null,{app_id:env.FEISHU_APP_ID,app_secret:env.FEISHU_APP_SECRET});
  const token=auth.tenant_access_token;
  if(!token)throw Error("No channel access");
  const route="im/v1/messages/"+origin.reply_to_message_id;
  const item=(await api(route,token)).data?.items?.[0];
  if(!originMatches(origin,item))throw Error("Unverified origin");
  if(bind){
    if(!Object.hasOwn(read(path.join(profile,"feishu_seen_message_ids.json")).message_ids,origin.reply_to_message_id))
      throw Error("No matching inbound event");
    if(fs.existsSync(target)&&read(target).match!==match)throw Error("Refusing recipient change");
    atomicWriteJson(target,{match,profile:"doudian-listing"});
  }
  return {origin,token,route};
}
async function deliver(text,id,current){
  const {origin,token,route}=await verifiedRoute();
  if(!current())throw Error("No longer active");
  const result=await api(route+"/reply",token,{msg_type:"text",content:JSON.stringify({text}),
    uuid:id.slice(0,32),reply_in_thread:!!origin.thread_id});
  if(!receiptValid(origin,result.data))throw Error("No matching Feishu receipt");
  return result.data.message_id;
}

export function deliveryStatus(dir=root){
  const file=path.join(dir,"hold");
  if(!fs.existsSync(file))return null;
  const h=read(file),f=path.join(dir,"alerts",eventId(h)+".json");
  const r=fs.existsSync(f)?read(f):{};
  return {code:h.code,kind:h.kind,reason:h.reason,source:h.source,status:r.status??"pending",
    attempts:r.attempts??0,at:r.at,retryAt:r.retryAt};
}
const inFlight=new Set();
export async function teacherNotice(dir,jobs,send=deliver,now=Date.now()){
  const job=jobs.find(j=>j.phase==="held"&&teacherReasons.has(j.reason)&&Number.isSafeInteger(j.heldAt));
  if(!job)return "none";
  const event={kind:"teacher",code:"web",at:job.heldAt,reason:job.reason,display:job.display};
  const location=path.join(dir,"teacher");
  fs.mkdirSync(location,{recursive:true,mode:0o700});
  const file=path.join(location,"hold");
  if(!fs.existsSync(file)||eventId(read(file))!==eventId(event))atomicWriteJson(file,event);
  return notifyHold(location,send,now);
}
export async function notifyHold(dir=root,send=deliver,now=Date.now()){
  const file=path.join(dir,"hold");
  if(!fs.existsSync(file))return "none";
  const lock={leaseFile:path.join(dir,"alert.lock")};
  if(inFlight.has(dir))return "busy";
  try{acquireBrowserProfileLease(lock)}catch{return "busy"}
  inFlight.add(dir);
  try{
    if(!fs.existsSync(file))return "none";
    const event=read(file),text=messageFor(event);
    if(!text)return "unsupported";
    const id=eventId(event);
    const f=path.join(dir,"alerts",id+".json");
    const prior=fs.existsSync(f)?read(f):{};
    if(prior.status==="sent"&&prior.receipt)return "sent";
    if(prior.status==="acknowledged")return "acknowledged";
    if(prior.retryAt>now)return "backoff";
    const current=()=>fs.existsSync(file)&&eventId(read(file))===id&&
      (!fs.existsSync(f)||!["sent","acknowledged"].includes(read(f).status));
    const record={event:id,code:event.code,kind:event.kind,at:now,attempts:(prior.attempts??0)+1};
    try{
      const receipt=await send(text,id,current);
      if(!receipt)throw Error("Missing receipt");
      atomicWriteJson(f,{...record,status:"sent",receipt:digest(receipt)});
      return "sent";
    }catch{
      if(!current())return "resolved";
      atomicWriteJson(f,{...record,status:"retry",retryAt:now+Math.min(900000,60000*2**(record.attempts-1))});
      return "retry";
    }
  }finally{inFlight.delete(dir);releaseBrowserProfileLease(lock)}
}
export function acknowledgeHold(event){
  const id=eventId(event);
  const f=path.join(root,"alerts",id+".json");
  if(!fs.existsSync(f)||read(f).status!=="sent")
    atomicWriteJson(f,{event:id,code:event.code,kind:event.kind,at:Date.now(),status:"acknowledged"});
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  if(!["check","bind"].includes(process.argv[2]))throw Error("check | bind");
  await verifiedRoute(process.argv[2]==="bind");
  console.log("Confirmed existing doudian-listing Feishu command and chat. No message sent.");
}
