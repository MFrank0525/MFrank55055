import {digest} from "../dist/src/autolist/scene-learning.js";
import {mainShop,snapshot,compareWeeks} from "../dist/src/autolist/scene-compass.js";
import {weeklyCandidates} from "../dist/src/autolist/scene-attribution.js";
import {day,listingId,chinaDay} from "../dist/src/autolist/shop-study-rules.js";

const count=n=>Number.isSafeInteger(n)&&n>=0;
const fields=["impressions","clicks","buyers","orders","gmv","spend","paid","refund"];
// Recheck the sealed, imported rows against the independent page receipt.
// Missing cells are left null. Totals below use only reported amounts, as in importCompass.
function verifyWeek({summary:s,rows,receipt:r,sha},now){
  const {from,to}=s;
  const total=k=>rows.reduce((sum,row)=>sum+(row[k]??0),0);
  const period=[from,to].every(d=>/^\d{4}-\d\d-\d\d$/.test(d)&&chinaDay(Date.parse(d))===d)&&
    Date.parse(to)-Date.parse(from)===6*day&&to<chinaDay(now);
  if(!period||!/^[a-f0-9]{64}$/.test(sha)||r?.shopName!==mainShop.watermarkText||
     r.from!==from||r.to!==to||r.count!==rows.length||s.count!==rows.length||
     rows.some(row=>!listingId(row.listing)||typeof row.title!=="string"||!row.title.trim()||
       fields.some(k=>row[k]!==null&&!count(row[k])))||new Set(rows.map(x=>x.listing)).size!==rows.length||
     !r.cardGmvFen||s.cardGmvFen!==r.cardGmvFen||s.cardGmvFen!==total("gmv")||s.orders!==total("orders")||
     s.paidFen!==total("paid")||s.refundFen!==total("refund")||s.reportedSpendFen!==total("spend")||
     s.missingSpend!==rows.filter(x=>x.spend===null).length||s.missingTraffic!==rows.filter(x=>x.impressions===null).length||
     !count(r.anchor?.clicks)||!count(r.anchor?.orders)||
     !rows.some(row=>row.listing===r.anchor.listing&&row.clicks===r.anchor.clicks&&row.orders===r.anchor.orders))
    throw Error("Unverified weekly receipt");
}

function sample(row){
  const {impressions,clicks,buyers,orders,paid,refund}=row;
  return [impressions,clicks,buyers,orders,paid,refund,row.spend].every(count)&&
    buyers<=orders&&compareWeeks(row,row)!=="insufficient";
}

function record(row,publication,prior){
  const {listing,impressions,clicks,buyers,orders,spend,paid,refund}=row;
  const missing=fields.filter(k=>row[k]===null);
  const issues=[];
  const traffic=impressions!==null&&clicks!==null&&clicks<=impressions;
  const conflict=clicks===0&&orders>0||buyers!==null&&(
    clicks!==null&&buyers>clicks||orders!==null&&buyers>orders);
  if(clicks!==null&&impressions!==null&&!traffic||conflict)issues.push("inconsistent-traffic");
  if(refund!==null&&paid!==null&&refund>paid)issues.push("inconsistent-refund");
  const eligible=sample(row);
  if(!eligible&&!issues.length&&!missing.length)issues.push("insufficient-sample");
  const earlier=prior?.get(listing);
  const adjacent=!prior?"missing-week":!earlier?"missing-listing":earlier.title!==row.title?"retitled":"same-listing";
  return {listing:digest(listing),impressions,clicks,buyers,orders,spend,paid,refund,
    ctr:traffic&&impressions>0&&!conflict?clicks/impressions:null,
    conversion:traffic&&clicks>0&&buyers!==null&&!conflict?buyers/clicks:null,
    missing,issues,eligible,adjacent,priorEligible:adjacent==="same-listing"?sample(earlier):null,
    publication,comparison:null};
}

// Read the current publication evidence on every report. A stored match can
// become ambiguous or lose its image binding when a publication is corrected.
export function weeklyEvidence(dir,completed,index,now=Date.now()){
  const dates=new Map(),weeks=new Map(),weekly=[];
  for(const {key} of index){
    const data=snapshot(dir,key);
    verifyWeek(data,now);
    const {from}=data.summary;
    if(dates.has(from))throw Error("Duplicate weekly receipt");
    dates.set(from,new Map(data.rows.map(r=>[r.listing,r])));
    weeks.set(key,{data});
  }
  for(const [key,entry] of weeks){
    const {summary:{from,to},rows}=entry.data;
    const prior=dates.get(chinaDay(Date.parse(from)-7*day));
    const {stats,matches}=weeklyCandidates(dir,completed,key);
    entry.links=new Map(matches.map(m=>[m.listing,m.candidate?.link]));
    const records=rows.map((row,i)=>record(row,matches[i].status,prior));
    entry.records=new Map(records.map(r=>[r.listing,r]));
    const count=fn=>records.filter(fn).length;
    weekly.push({from,to,records,stats:{...stats,adjacentWeek:!!prior,
      positive:count(r=>r.orders>0),zero:count(r=>r.orders===0),unknown:count(r=>r.orders===null),
      orders:entry.data.summary.orders,missingSpend:count(r=>r.spend===null),
      missingTraffic:count(r=>r.impressions===null||r.clicks===null||r.buyers===null),
      conflicts:count(r=>r.issues.includes("inconsistent-traffic")),eligible:count(r=>r.eligible),
      sameListing:count(r=>r.adjacent==="same-listing"),eligibleBoth:count(r=>r.priorEligible&&r.eligible)}});
  }
  const bound=cover=>{
    const link=weeks.get(cover.week).links.get(cover.listing);
    return !!link&&link.imageDigest===cover.imageDigest&&link.set===cover.set&&link.slot===cover.slot;
  };
  return {weekly,weeks,bound};
}

export function missingControls(weekly){
  for(const {records,stats} of weekly){
    const awaiting=records.filter(r=>r.eligible&&r.priorEligible&&r.publication==="pending-cover"&&
      !r.comparison&&!r.issues.includes("unverified-publication"));
    for(const row of awaiting)row.issues.push("missing-cover-controls");
    stats.awaitingControls=awaiting.length;
  }
}

export function weeklyLines(weekly){
  if(!weekly?.length)return [];
  const {from,to,stats:s}=weekly[0];
  return ["最新完整周报（"+from+" 至 "+to+"）有 "+s.listings+" 条商品，"+s.positive+" 条成交、"+
    s.zero+" 条明确零单、"+s.unknown+" 条订单未知，已记录 "+s.orders+" 单。缺曝光、点击或成交人数 "+
    s.missingTraffic+" 条，流量与成交待核 "+s.conflicts+" 条，缺投放 "+s.missingSpend+" 条。仅 "+s.eligible+
    " 条达到单周对照样本要求。",
    "重新核对 "+s.inspected+" 份发布档案，唯一关联到已发布图片 "+s.pending+" 条，缺图片凭证 "+
    s.missing+" 条，匹配不唯一 "+s.ambiguous+" 条，未匹配 "+s.unmatched+" 条。"+
    (s.adjacentWeek?"与相邻前周同链接同标题 "+s.sameListing+" 条，两周均达到样本要求 "+s.eligibleBoth+
      " 条，其中已关联发布图片、待核封面和控制条件 "+s.awaitingControls+" 条。":"缺相邻前周，无法核对同商品变化。")+
    "已发布图片仍需整周实际封面及控制条件凭证。"];
}
