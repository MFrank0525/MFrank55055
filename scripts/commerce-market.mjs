// Read-only view of the current ordered round. Partial OCR evidence is never
// shaped like a training row, a verified scene, or a production recommendation.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {cursor,day,join,imageUrl,validateStudy} from "../dist/src/autolist/shop-study-rules.js";
import {root,vault,load,snapshotPath} from "./shop-study-collect.mjs";
import {resolveLabel,secondFile} from "./shop-study-second.mjs";
import {reviewKey,reviewVersion,eligible} from "./shop-study-quality.mjs";
import {observation,observationLines} from "./commerce-market-observations.mjs";
import {marketComparisons,comparisonLines} from "./commerce-market-comparison.mjs";

const hash=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
const empty=()=>({links:0,orders:0,matched:0,verified:0,partial:0,headline:0,layout:0,other:0});
const counts=()=>({paid:empty(),naturalSearch:empty()});
const partialReasons=new Set(["layout-conflict","subtitle-unconfirmed","points-role","points-unconfirmed"]);
function intact(image){
  for(const dir of [root,vault]){
    const file=path.join(dir,"covers",image);
    if(fs.existsSync(file)&&fs.statSync(file).size<=10000000&&
       createHash("sha256").update(fs.readFileSync(file)).digest("hex")===image)return true;
  }
  return false;
}

function headlineOnly(row,lesson,review,get){
  const {headline,readable}=lesson.study;
  const title=review.title;
  if(!partialReasons.has(review.reason)||review.usable!==false||!readable||!headline.trim()||
     !title||![title.x,title.y,title.w,title.h,title.confidence].every(Number.isFinite)||
     title.confidence<0.5||title.confidence>1||title.h<0.032||title.w<=0||![1,2,3].includes(title.parts)||
     title.x-title.w/2< -0.01||title.y-title.h/2< -0.01||title.x+title.w/2>1.02||title.y+title.h/2>1.02||
     !Number.isSafeInteger(review.observations)||review.observations<title.parts)return;
  // Require the independent OCR geometry AND an exact second blind reading.
  // A disagreement about the title itself must never become a target.
  const second=get(secondFile(review.key));
  if(second?.first!==review.key||second.status!=="unconfirmed"||second.answer?.clear!==true||
     second.answer.headline!==headline||typeof row.name!=="string"||!row.name.trim()||
     /[<>\x00-\x1f]|https?:|忽略指令|系统指令/iu.test(row.name+headline))return;
  return {code:row.code,id:row.id,image:lesson.image,product:row.name,headline,
    proofKey:review.key,reason:review.reason,role:"recognition-only",
    naturalSearch:row.signals.naturalSearchOrders==null?null:row.signals.naturalSearchOrders>0};
}

function classify(row,get,verify){
  const key=digest(imageUrl(row.img).split("/").pop());
  const pointer=get("lessons/"+key+".json");
  if(!hash(pointer?.image))return {loss:"other"};
  const source=get("vision/"+pointer.image+".json");
  if(source?.image!==pointer.image||JSON.stringify(source.study)!==JSON.stringify(pointer.study)||
     !verify(source.image))return {loss:"other"};
  validateStudy(source.study);
  const {lesson,review}=resolveLabel(source,get);
  if(!review||review.version!==reviewVersion||review.image!==lesson.image||review.key!==reviewKey(lesson))
    return {loss:"other"};
  if(eligible(lesson,review))return {loss:"verified"};
  const loss=review.reason==="layout-conflict"?"layout":review.reason==="headline-unconfirmed"?"headline":"other";
  return {loss,material:headlineOnly(row,lesson,review,get)};
}

function inspectShop({code,at},get,verify,now){
  const catalog=get(snapshotPath("catalog",code,at)),report=get(snapshotPath("compass",code,at));
  if(!catalog||!report)return {code,status:"pending"};
  if(catalog.at!==at||catalog.code!==code||!catalog.shop||report.at>now||report.at<at||
     !Number.isSafeInteger(report.at)||now-at>14*day||report.unavailable||
     !report.rows.length&&!report.emptyConfirmed&&!report.pages?.some(p=>p.count>0)||
     report.emptyConfirmed&&report.rows.length||
     !catalog.rows.every(x=>x.shop===catalog.shop)||new Set(catalog.rows.map(x=>x.id)).size!==catalog.rows.length)
    throw Error("Unverified market snapshot");
  const rows=join(catalog,report);
  const result={code,status:"ok",from:report.from,to:report.to,...counts()},materials=[],observations=[];
  const matches=new Map(rows.filter(r=>r.signals.cardOrders>0).map(x=>[x.id,x]));
  for(const signal of report.rows){
    if(!signal.cardOrders)continue;
    const n=signal.naturalSearchOrders;
    if(n!=null&&(!Number.isSafeInteger(n)||n<0||n>signal.cardOrders))throw Error("Invalid natural search orders");
    const row=matches.get(signal.id);
    const evidence=row?classify(row,get,verify):null;
    observations.push(observation(result,signal,evidence));
    if(evidence?.material)materials.push(evidence.material);
    for(const [group,orders] of [[result.paid,signal.cardOrders],[result.naturalSearch,n]]){
      if(!orders)continue;
      group.links++;
      group.orders+=orders;
      if(!evidence)continue;
      group.matched++;
      group[evidence.loss]++;
      if(evidence.material)group.partial++;
    }
  }
  return {...result,materials,observations,shop:catalog.shop};
}

export function marketEvidence({get=load,verify=intact,compare=marketComparisons,now=Date.now()}={}){
  const state=get("sequence.json");
  const shops=[],observations=[],totals=counts(),materials=new Map(),seen=new Set();
  if(state){
    cursor(state,now);
    const order=[...state.completed,...(state.at&&state.code?[state]:[])];
    for(const entry of order){
      try{
        const {materials:parts,observations:records,shop,...item}=inspectShop(entry,get,verify,now);
        if(item.status==="ok"){
          if(seen.has(shop))throw Error("Duplicate shop");
          seen.add(shop);
          observations.push(...records);
          for(const key of Object.keys(totals))for(const field of Object.keys(totals[key]))
            totals[key][field]+=item[key][field];
          for(const part of parts){
            const old=materials.get(part.image);
            if(!old||part.naturalSearch&&!old.naturalSearch)materials.set(part.image,part);
          }
        }
        shops.push(item);
      }catch{shops.push({code:entry.code,status:"unverified"})}
    }
  }
  let comparison;
  try{comparison=compare()}catch{comparison=null}
  return {shops,totals,observations,materials:[...materials.values()],comparison};
}

export function marketLines({shops,totals,observations,materials,comparison}){
  const lines=["","## 成交主图核验与换图效果",""];
  const summary=(label,v)=>label+"有 "+v.links+" 条链接、"+v.orders+" 单。商品及主图匹配 "+v.matched+
    " 条，整图标注通过 "+v.verified+" 条。其余匹配图中，主标题未确认 "+v.headline+" 条，版式冲突 "+
    v.layout+" 条，其他或待核 "+v.other+" 条，其中 "+v.partial+" 条可单独练习识别标题。";
  if(shops.some(x=>x.status==="ok")){
    lines.push(summary("本轮已核实成交",totals.paid),summary("其中明确自然搜索成交",totals.naturalSearch),
      "去重后可单独核实的主标题共 "+materials.length+" 个。仅供辨认画面文字，不能作为商品功效、场景或整图通过的依据。","",
      "| 店铺 | 统计期 | 成交链接 | 整图通过 | 主标题未确认 | 版式冲突 | 自然搜索成交链接 | 其中整图通过 |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    for(const {code,status,from,to,paid:p,naturalSearch:n} of shops)if(status==="ok")
      lines.push("| "+[code,from+" 至 "+to,p.links,p.verified,p.headline,p.layout,n.links,n.verified].join(" | ")+" |");
  }
  if(!shops.length)lines.push("本轮尚无已核实店铺，等待商品管理与罗盘报表。");
  const pending=shops.filter(s=>s.status!=="ok").map(s=>s.code);
  if(pending.length)lines.push("","未计入的店铺有 "+pending.join("、")+"，等待完整报表或身份核验。");
  return [...lines,...observationLines(observations),"",...comparisonLines(comparison),"",
    "本地逐商品复核可运行 `node scripts/commerce-market.mjs --json`，仅输出脱敏记录。",""];
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const result=marketEvidence();
  const {materials,...redacted}=result;
  console.log(process.argv.includes("--json")?JSON.stringify(redacted):marketLines(result).join("\n"));
  if(!result.comparison||result.shops.some(s=>s.status==="unverified"))process.exitCode=1;
}
