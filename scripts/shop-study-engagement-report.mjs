// Local display only. Keep product-card visitors, click events and orders separate.
import {cardEngagement,cursor,join} from "../dist/src/autolist/shop-study-rules.js";

export const rate=n=>n==null?"—":(100*n).toFixed(2)+"%";
export function trafficView(signals){
  const data=cardEngagement(signals);
  const {show,clicks,conflict}=data;
  const clicked=data.kind==="clicked";
  const exposed=!conflict&&show>0;
  return {...data,knownOrders:signals.cardOrders!=null,flags:{exposed,clicked,noOrder:clicked&&signals.cardOrders===0,
    noClick:exposed&&clicks===0}};
}

function totals(rows){
  const valid=rows.filter(r=>!r.conflict);
  const pairs=valid.filter(r=>r.show!=null&&r.clicks!=null);
  const events=valid.filter(r=>r.clickCount!=null);
  const sum=(list,key)=>list.length?list.reduce((n,r)=>n+r[key],0):null;
  const show=sum(pairs,"show"),clicks=sum(pairs,"clicks");
  const count=k=>valid.filter(r=>r.flags[k]).length;
  return [pairs.length,show??"—",clicks??"—",rate(show>0?clicks/show:null),
    events.length?sum(events,"clickCount")+"（"+events.length+" 条）":"—",
    valid.some(r=>r.knownOrders&&(r.clicks!=null||r.clickCount!=null))?count("noOrder"):"—",
    pairs.length?count("noClick"):"—",valid.length-pairs.length,rows.length-valid.length];
}

// Read only the ordered round's catalog and Compass snapshots. No vision files,
// training labels, browsing or inference are needed for this summary.
export function engagementLines(seq,get,now=Date.now()){
  const lines=["","## 商品卡曝光与点击",""];
  const state=cursor(seq,now);
  const stores=[...state.completed,...(state.code&&state.at?[state]:[])];
  const seen=new Set(),pending=[],table=[],partial=[];
  for(const {code,at} of stores){
    try{
      const catalog=get("catalog",code,at),report=get("compass",code,at);
      if(!catalog||!report||catalog.code!==code||catalog.at!==at||!catalog.shop||seen.has(catalog.shop)||
         !Number.isSafeInteger(report.at)||report.at<at||report.at>now||report.unavailable||
         report.emptyConfirmed&&report.rows.length||!report.emptyConfirmed&&!report.rows.length&&!report.pages?.some(p=>p.count>0))
        throw Error("Unverified study snapshot");
      const rows=join(catalog,report).map(r=>trafficView(r.signals));
      if(report.visibleOnly||report.rows.length<report.total||report.pages?.reduce((n,p)=>n+p.count,0)<report.total)partial.push(code);
      const cells=[code,report.from+" 至 "+report.to,...totals(rows)];
      table.push("| "+cells.join(" | ")+" |");
      seen.add(catalog.shop);
    }catch{pending.push(code)}
  }
  if(table.length)lines.push("仅统计本轮入选链接。曝光人数与点击人数按两项齐全、无冲突的链接加总，跨链接未去重。人数点击率用点击人数合计除以曝光人数合计。点击次数单列，括号内为已核实次数的链接数。","",
    "| 店铺 | 统计期 | 人数齐全链接 | 曝光人数 | 点击人数 | 人数点击率 | 点击次数 | 有点击且零单 | 有曝光且零点击 | 人数缺失 | 指标冲突 |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",...table,"",
    "后四列按链接计数。缺失包括商品或首图未匹配、未采到曝光或点击人数。仅有点击次数的链接可同时计入有点击且零单和人数缺失。横线表示无可核实数值。","",
    "曝光帮助筛选标题与需求匹配的研究样本，点击帮助比较主图吸引力。流量来源、位置和价格也会影响两者，不能据此认定标题或主图优质。","");
  else lines.push("等待已核实的商品管理与罗盘数据。","");
  if(partial.length)lines.push(partial.join("、")+" 店只核实了部分链接。旧报表可能只保留成交链接，不能据此推断其他链接没有点击。","");
  if(pending.length)lines.push("暂未计入的店铺为 "+pending.join("、")+"，需要核对商品和罗盘快照。","");
  return lines;
}
