import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { atomicWriteJson } from "../utils/atomic-file.js";
import { digest,loadCase } from "./scene-learning.js";
import { SHOP_SPECS } from "./shop-rules.js";
import { readImageSet } from "./scene-feedback-action.js";

export const mainShop = SHOP_SPECS.find(s=>s.shopCode==="11")!;
const read=(file:string)=>JSON.parse(fs.readFileSync(file,"utf8"));
const day=86400000;
const chinaDay=(time:number)=>new Date(time+8*3600000).toISOString().slice(0,10);
const valid=(s:string)=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
const date=(s:string)=>{
  const t=Date.parse(s);
  if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==s)throw Error("Invalid period");
  return t;
};
function value(s:string,money=false){
  if(s==="-")return null;
  if(!(money?/^\d+(\.\d{1,2})?$/:/^\d+$/).test(s))throw Error("Invalid Compass value "+s);
  const n=money?Math.round(Number(s)*100):Number(s);
  if(!Number.isSafeInteger(n))throw Error("Bad count");
  return n;
}
// The workbook does not identify the shop. Require a separately observed page and matching totals.
interface Receipt {
  shopName:string; from:string; to:string; count:number; cardGmvFen:number;
  anchor:{listing:string;clicks:number;orders:number};
}
export function parseCompass(table:string[][],receipt:Receipt){
  const {shopName,from,to,count,cardGmvFen,anchor}=receipt;
  if(shopName!==mainShop.watermarkText||date(to)-date(from)!==6*day||
    date(to)>=date(chinaDay(Date.now()))||
    !count||count!==table.length-1)throw Error("Unverified shop, week or row count");
  const [header,...data]=table;
  if(!header.length||new Set(header).size!==header.length)throw Error("Invalid header");
  const seen=new Set<string>();
  const period=from.replaceAll("-","/")+"-"+to.replaceAll("-","/");
  const rows=data.map(values=>{
    if(values.length!==header.length)throw Error("Missing columns");
    const get=(label:string)=>{
      const x=values[header.indexOf(label)];
      if(typeof x!=="string"||!x.trim())throw Error("Missing "+label);
      return x;
    };
    const listing=get("商品编码");
    if(!/^\d{15,24}$/.test(listing)||seen.has(listing)||get("载体")!=="商品卡"||
      get("统计周期")!==period||
      ["终端类型","品类","自营/合作"].some(k=>get(k)!=="全部"))throw Error("Ambiguous listing or channel");
    seen.add(listing);
    const impressions=value(get("商品曝光人数")),clicks=value(get("商品点击人数")),buyers=value(get("成交人数"));
    return {listing,title:get("商品名称"),impressions,clicks,buyers,orders:value(get("成交订单数")),
      gmv:value(get("成交金额"),true),paid:value(get("用户支付金额"),true),
      refund:value(get("退款金额（支付时间）"),true),spend:value(get("投放消耗（店铺被投）"),true),
      ctr:impressions&&clicks!==null?clicks/impressions:null,
      conversion:clicks&&buyers!==null?buyers/clicks:null};
  });
  const total=(k:"gmv"|"paid"|"refund"|"spend"|"orders")=>rows.reduce((n,r)=>n+(r[k]??0),0);
  if(!cardGmvFen||total("gmv")!==cardGmvFen||
    !rows.some(r=>r.listing===anchor.listing&&r.clicks===anchor.clicks&&r.orders===anchor.orders))
    throw Error("Compass page and export disagree");
  const summary={shop:mainShop.shopCode,from,to,count,cardGmvFen,orders:total("orders"),paidFen:total("paid"),
    refundFen:total("refund"),reportedSpendFen:total("spend"),missingSpend:rows.filter(r=>r.spend===null).length,
    missingTraffic:rows.filter(r=>r.impressions===null).length};
  return {summary,rows};
}

export function importCompass(root:string,file:string,receipt:Receipt){
  if(fs.statSync(file).size>16000000)throw Error("Oversize export");
  const input=fs.readFileSync(file);
  const table=JSON.parse(execFileSync("python3",["scripts/compass-xlsx.py"],{input,encoding:"utf8",maxBuffer:32000000}));
  const data=parseCompass(table,receipt);
  const snapshot={...data,receipt,sha:createHash("sha256").update(input).digest("hex")};
  const key=digest(JSON.stringify(snapshot));
  atomicWriteJson(path.join(root,"compass",key+".json"),snapshot);
  return {key,...data.summary};
}
type Snapshot=ReturnType<typeof parseCompass>;
type Row=Snapshot["rows"][number];
export function snapshot(root:string,key:string):Snapshot{
  if(!valid(key))throw Error("Invalid snapshot");
  const s=read(path.join(root,"compass",key+".json"));
  if(digest(JSON.stringify(s))!==key||s.summary.shop!==mainShop.shopCode)throw Error("Invalid snapshot checksum");
  return s;
}
export function overview(root:string){
  const dir=path.join(root,"compass");
  if(!fs.existsSync(dir))return [];
  return fs.readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).map(f=>{
    const key=f.slice(0,-5);
    return {key,...snapshot(root,key).summary};
  }).sort((a,b)=>b.to.localeCompare(a.to));
}

export interface Cover {
  week:string; listing:string; priceFen:number; imageDigest:string; set?:string; slot?:number;
  stableCover:true; controls:string; verifiedAt:string;
}
function verifyCover(root:string,c:Cover){
  const {summary,rows}=snapshot(root,c.week);
  const row=rows.find(r=>r.listing===c.listing);
  if(!row||!valid(c.imageDigest)||!Number.isSafeInteger(c.priceFen)||c.priceFen<=0||c.stableCover!==true||
    typeof c.controls!=="string"||!c.controls.trim()||date(c.verifiedAt)<=date(summary.to)||
    date(c.verifiedAt)>Date.now()+8*3600000)throw Error("Need a verified full-week cover and comparable controls");
  if(c.set!==undefined||c.slot!==undefined){
    if(!valid(c.set!)||!Number.isSafeInteger(c.slot))throw Error("Bad image link");
    const {caseId,records,recordedAt}=readImageSet(root,c.set!);
    if(!Number.isFinite(Date.parse(recordedAt))||chinaDay(Date.parse(recordedAt))>=summary.from)
      throw Error("Image must be archived before the first full attribution day");
    const scene=loadCase(root,caseId),shot=records[c.slot!-1];
    if(!shot||shot.shop!==summary.shop||shot.imageDigest!==c.imageDigest||shot.slot!==c.slot||
      shot.id!==scene.selected[shot.round-1]||scene.lesson||scene.taskId.startsWith("trial-")||
      !scene.record||!scene.batch)throw Error("Cover does not match a production image");
  }
  return {summary,row};
}
export function compareWeeks(a:Row,b:Row){
  function usable(r:Row){
    return r.impressions!==null&&r.impressions>=1000&&r.clicks!==null&&r.clicks>=50&&r.clicks<r.impressions&&
      r.buyers!==null&&r.buyers>=5&&r.buyers<=r.clicks&&r.paid!==null&&r.paid>0&&r.refund!==null&&
      r.refund<=r.paid&&r.spend!==null;
  }
  if(!usable(a)||!usable(b))return "insufficient";
  const cost=(r:Row)=>r.spend!/r.impressions!;
  if(Math.abs(cost(a)-cost(b))>0.2*Math.max(cost(a),cost(b)))return "mixed";
  const p=(a.clicks!+b.clicks!)/(a.impressions!+b.impressions!);
  const se=Math.sqrt(p*(1-p)*(1/a.impressions!+1/b.impressions!));
  const net=(r:Row)=>(r.paid!-r.refund!-r.spend!)/r.impressions!;
  const better=(x:Row,y:Row)=>x.ctr!-y.ctr!>1.96*se&&x.conversion!>=y.conversion!&&
    x.refund!/x.paid!<=y.refund!/y.paid!&&net(x)>net(y)&&net(x)>0;
  return better(b,a)?"win":better(a,b)?"loss":"mixed";
}
export function evaluate(root:string,old:Cover,next:Cover){
  const a=verifyCover(root,old),b=verifyCover(root,next);
  if(!next.set||a.row.title!==b.row.title||old.listing!==next.listing||old.priceFen!==next.priceFen||old.controls!==next.controls||
    old.imageDigest===next.imageDigest||date(b.summary.from)-date(a.summary.to)!==day||
    old.verifiedAt!==next.verifiedAt)throw Error("Require adjacent controlled weeks for the same listing");
  return {result:compareWeeks(a.row,b.row),from:a.summary.from,to:b.summary.to,listing:next.listing};
}
export function compareCovers(root:string,pair:{old:Cover;next:Cover}){
  const {old,next}=pair;
  const report=evaluate(root,old,next);
  const file=path.join(root,"comparisons",digest(JSON.stringify([report.listing,report.to]))+".json");
  if(fs.existsSync(file)){
    const prior=read(file);
    if (prior.checksum!==digest(JSON.stringify([prior.old,prior.next]))) throw Error("Comparison checksum");
    for(const k of ["old","next"] as const){
      if((["week","set","slot","imageDigest","priceFen","controls"] as const).some(f=>prior[k][f]!==pair[k][f]))throw Error("Conflicting cover");
    }
  }
  const pairData={old,next,report,checksum:digest(JSON.stringify([old,next]))};
  outcomes(root,{file:path.basename(file),data:pairData});
  if(!fs.existsSync(file))atomicWriteJson(file,pairData);
  return report;
}
export function outcomes(root:string,update?:{file:string;data:unknown}){
  const dir=path.join(root,"comparisons");
  const signals=new Map<string,Set<string>>();
  const linked=new Map<string,string>();
  const owners=new Map<string,string>();
  const files=new Set(fs.existsSync(dir)?fs.readdirSync(dir).filter(f=>f.endsWith(".json")):[]);
  if(update)files.add(update.file);
  for(const file of files){
    const {old,next,checksum}=update?.file===file?update.data:read(path.join(dir,file));
    if(checksum!==digest(JSON.stringify([old,next])))throw Error("Comparison checksum");
    const {result,listing,from,to}=evaluate(root,old,next);
    if(file!==digest(JSON.stringify([listing,to]))+".json")throw Error("Invalid comparison");
    for(const [start,c] of [[date(from),old],[date(to)-6*day,next]] as const){
      const identity=JSON.stringify([c.imageDigest,c.priceFen,c.controls]);
      if(owners.has(c.imageDigest)&&owners.get(c.imageDigest)!==listing)throw Error("Image linked to another listing");
      owners.set(c.imageDigest,listing);
      for(let offset=0;offset<7;offset++){
        const id=listing+":"+(start+offset*day);
        if(linked.has(id)&&linked.get(id)!==identity)throw Error("Conflicting daily covers");
        linked.set(id,identity);
      }
    }
    if(result!=="win"&&result!=="loss")continue;
    for(const [c,verdict] of [[next,result],[old,result==="win"?"loss":"win"]]){
      if(!c.set)continue;
      const id=c.set+":"+c.slot;
      if(!signals.has(id))signals.set(id,new Set());
      signals.get(id)!.add(verdict);
    }
  }
  return signals;
}
