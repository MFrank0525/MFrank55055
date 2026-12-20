// Only full Compass exports contain both zero-order rows and confirmed buyer counts.
// Revalidate archived cover pairs. Today's cover on a rolling report cannot prove
// which cover a buyer saw, or that price and traffic controls stayed unchanged.
import fs from "node:fs";
import path from "node:path";
import {digest,library} from "../dist/src/autolist/scene-learning.js";
import {fileURLToPath} from "node:url";
import {weeklyEvidence,weeklyLines,missingControls} from "./commerce-market-weekly.mjs";
import {overview,evaluate,outcomes,compareWeeks} from "../dist/src/autolist/scene-compass.js";
import {day,listingId,chinaDay} from "../dist/src/autolist/shop-study-rules.js";

const count=n=>Number.isSafeInteger(n)&&n>=0;
function metrics(row){
  const {impressions,clicks,buyers,orders,spend,paid,refund}=row;
  if(![impressions,clicks,buyers,orders,spend,paid,refund].every(count)||
     clicks>impressions||buyers>clicks||buyers>orders||refund>paid)return;
  return {impressions,clicks,buyers,orders,spend,paid,refund,
    ctr:impressions?clicks/impressions:null,conversion:clicks?buyers/clicks:null,
    ordersPerClick:clicks?orders/clicks:null,ordersPerExposure:impressions?orders/impressions:null};
}

// evaluate() already binds the exact listing, verified controls, price and
// published new cover. Recompute ratios from counts and retain weak results.
export function inspectPair(old,next,a,b,now=Date.now()){
  const previous=a.rows.filter(x=>x.listing===old.listing);
  const current=b.rows.filter(x=>x.listing===next.listing);
  if(previous.length!==1||current.length!==1||!listingId(old.listing)||old.listing!==next.listing||
      !previous[0].title?.trim()||previous[0].title!==current[0].title||old.controls!==next.controls||!old.controls?.trim()||
      old.stableCover!==true||next.stableCover!==true||old.imageDigest===next.imageDigest||
      !count(old.priceFen)||old.priceFen===0||old.priceFen!==next.priceFen||a.summary.shop!==b.summary.shop)
    throw Error("Incomparable market evidence");
  const dates=[a.summary.from,a.summary.to,b.summary.from,b.summary.to];
  if(!dates.every(d=>/^\d{4}-\d\d-\d\d$/.test(d)&&chinaDay(Date.parse(d))===d)||
     dates[3]>=chinaDay(now)||dates.some((d,i)=>Date.parse(d)-Date.parse(dates[0])!==[0,6,7,13][i]*day))
    throw Error("Unverified market period");
  const before=metrics(previous[0]),after=metrics(current[0]);
  const result=before&&after?compareWeeks(before,after):"insufficient";
  return {listing:digest(old.listing),from:dates[0],to:dates[3],before,after,result};
}

export function summarizePairs(rows,weeks){
  // Overlapping windows for one listing cannot be counted as independent wins.
  const totals={weeks,win:0,loss:0,mixed:0,insufficient:0,overlap:0,pairs:[]};
  const last=new Map();
  for(const pair of rows.slice().sort((a,b)=>a.from.localeCompare(b.from))){
    if(last.get(pair.listing)>=pair.from){totals.overlap++;continue}
    last.set(pair.listing,pair.to);
    totals.pairs.push(pair);
    totals[pair.result]++;
  }
  return totals;
}

export function marketComparisons(dir=library){
  const completed=dir===library?fileURLToPath(new URL("../data/auto-listing/completed-products",import.meta.url)):
    path.join(dir,"completed-products");
  const {weekly,weeks,bound}=weeklyEvidence(dir,completed,overview(dir));
  const folder=path.join(dir,"comparisons");
  let unverified=0;
  // Verify checksums, ownership, identity, archived image set and daily conflicts.
  outcomes(dir);
  const pairs=[],records=new Map();
  const files=fs.existsSync(folder)?fs.readdirSync(folder):[];
  for(const file of files.filter(n=>n.endsWith(".json")).sort()){
    const {old,next,checksum}=JSON.parse(fs.readFileSync(path.join(folder,file),"utf8"));
    if(checksum!==digest(JSON.stringify([old,next])))throw Error("Market pair checksum");
    const check=evaluate(dir,old,next);
    const pair=inspectPair(old,next,weeks.get(old.week).data,weeks.get(next.week).data);
    const record=weeks.get(next.week).records.get(pair.listing);
    if(!bound(next)||old.set!==undefined&&!bound(old)){
      unverified++;
      record.issues.push("unverified-publication");
      continue;
    }
    records.set(pair,record);
    if(check.result!==pair.result&&pair.result!=="insufficient")throw Error("Market metrics disagree");
    pairs.push(pair);
  }
  const result=summarizePairs(pairs,weekly.length);
  for(const [pair,record] of records)record.comparison=result.pairs.includes(pair)?pair.result:"overlap";
  missingControls(weekly);
  return {...result,weekly,unverified};
}

export function comparisonLines(c){
  if(!c)return ["主店完整周报或换图凭证未通过核验，暂停市场效果判断。"];
  const lines=["主店已核对 "+c.weeks+" 份完整周报。同商品相邻两周换图对照 "+c.pairs.length+
    " 组，观察到改善 "+c.win+" 组、下降 "+c.loss+" 组、未分胜负 "+c.mixed+" 组、数据不足 "+c.insufficient+
    " 组。另有 "+c.overlap+" 组窗口重叠，不重复计数。"];
  lines.push(...weeklyLines(c.weekly));
  if(c.unverified)lines.push("另有 "+c.unverified+" 组无法重新确认发布图片归属，已排除。");
  const last=c.pairs.filter(p=>p.result!=="insufficient").at(-1);
  if(last){
    const pct=x=>(x*100).toFixed(2)+"%";
    const stats=r=>r.impressions+" 人曝光、"+r.clicks+" 人点击、"+r.buyers+" 人成交、"+r.orders+" 单，点击率 "+
      pct(r.ctr)+"，点击成交率 "+pct(r.conversion)+"，每百名点击者下单 "+(r.ordersPerClick*100).toFixed(2)+
      " 单，每千名曝光者下单 "+(r.ordersPerExposure*1000).toFixed(2)+" 单";
    lines.push("最近一组可比较记录（"+last.from+" 至 "+last.to+"），换图前 "+stats(last.before)+"，换图后 "+stats(last.after)+"。");
  }else lines.push("尚无充分的同商品对照。需核实相邻完整两周的实际封面、价格、活动与流量环境。");
  lines.push("对照只描述换图前后差异，不归因于专项权重。按成交排序采集的链接不用于估算全店转化。");
  return lines;
}
