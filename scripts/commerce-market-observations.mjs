import {digest} from "../dist/src/autolist/scene-learning.js";

const count=n=>Number.isSafeInteger(n)&&n>=0?n:null;
export function observation({code,from,to},signal,evidence){
  const issues=[];
  const cardShow=count(signal.cardShow),cardClicks=count(signal.cardClicks),cardOrders=signal.cardOrders;
  if(cardShow===null||cardClicks===null)issues.push("card-traffic-missing");
  if(cardClicks===0&&cardOrders>0)issues.push("card-zero-with-orders");
  if(cardShow!==null&&cardClicks>cardShow)issues.push("card-traffic-inconsistent");
  const ctr=cardShow>0&&cardClicks>0&&cardClicks<=cardShow?cardClicks/cardShow:null;

  // Earlier archives contain positional cells, without evidence of the click
  // header. Preserve observed orders, never use that cell as a denominator.
  const naturalSearchOrders=count(signal.naturalSearchOrders);
  const searchOrders=count(signal.searchOrders);
  if(naturalSearchOrders===null)issues.push("natural-search-unknown");
  const conflict=signal.clickEvidence==="zero-with-orders"||
    signal.searchClicks===0&&searchOrders>0||signal.naturalSearchClicks===0&&naturalSearchOrders>0;
  const verified=signal.clickEvidence==="verified"&&!conflict;
  const searchClicks=verified?count(signal.searchClicks):null;
  const naturalSearchClicks=verified&&signal.naturalSearchClicks===searchClicks?searchClicks:null;
  if(conflict)issues.push("search-zero-with-orders");
  else if(naturalSearchClicks===null)issues.push("natural-search-clicks-unverified");
  const adCost=Number.isFinite(signal.adCost)&&signal.adCost>=0?signal.adCost:null;
  if(!evidence)issues.push("unmatched-cover");
  return {code,from,to,listing:digest(signal.id),cover:evidence?.loss??"unmatched",
    headlineOnly:!!evidence?.material,cardOrders,cardShow,cardClicks,ctr,searchOrders,searchClicks,
    naturalSearchOrders,naturalSearchClicks,naturalOrders:count(signal.naturalOrders),adCost,issues};
}

export function observationLines(rows){
  if(!rows?.length)return [];
  const count=fn=>rows.filter(fn).length;
  const card=rows.filter(r=>r.cardShow!==null&&r.cardClicks!==null);
  const total=k=>card.length?card.reduce((v,r)=>v+r[k],0):"未知";
  const natural=rows.filter(r=>r.naturalSearchOrders>0);
  return ["","成交样本中 "+card.length+" 条同时有商品卡曝光和点击人数，按链接合计曝光 "+total("cardShow")+
    " 人、点击 "+total("cardClicks")+" 人。跨链接未去重。有订单但点击为零 "+count(r=>r.issues.includes("card-zero-with-orders"))+
    " 条，单独待核，不计算比率。",
    "缺少商品卡投放消耗 "+count(r=>r.adCost===null)+" 条，自然流量订单未知 "+count(r=>r.naturalOrders===null)+
    " 条。非投放时段订单不能替代自然流量订单。",
    "自然搜索订单明确为零 "+count(r=>r.naturalSearchOrders===0)+" 条，未知 "+count(r=>r.naturalSearchOrders===null)+
    " 条。自然搜索成交的 "+natural.length+" 条中，已核实自然搜索点击次数的有 "+
    natural.filter(r=>r.naturalSearchClicks>0).length+" 条，订单与零点击并存 "+natural.filter(r=>r.issues.includes("search-zero-with-orders")).length+
    " 条。点击次数与商品卡点击人数分开核对，缺少渠道成交人数时不算点击成交率。"];
}
