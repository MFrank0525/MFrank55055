import path from "node:path";
import fs from "node:fs";
import {snapshot,mainShop} from "../dist/src/autolist/scene-compass.js";
import {atomicWriteFile} from "../dist/src/utils/atomic-file.js";

export function dashboard(root,key,attribution){
  const {summary,rows}=snapshot(root,key);
  const {receipt}=JSON.parse(fs.readFileSync(path.join(root,"compass",key+".json"),"utf8"));
  const links=Object.fromEntries((attribution?.matches||[]).map(m=>[m.listing,{status:m.status,score:m.candidate?.link?.score}]));
  const data=JSON.stringify({links,stats:attribution?.stats,name:mainShop.watermarkText,summary,rows,shop:receipt?.shop,focus:receipt?.focus}).replaceAll("<","\\u003c");
  const file=path.join(root,"reports",summary.to+"-"+key.slice(0,10)+".html");
  atomicWriteFile(file,`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>旗舰店 · 商品卡经营周报</title>
<style>
*{box-sizing:border-box}body{background:#f5f6f2;color:#193130;max-width:1400px;margin:auto;padding:3vw;font:15px/1.6 system-ui}
h1{font-size:clamp(20px,3vw,34px);margin:6px 0}h2{font-size:20px;margin:28px 0 8px}
small,p{color:#45625e}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:10px}
article,aside{border-radius:12px;background:white;padding:15px}b{display:block;font-size:24px}aside{margin:14px 0;background:#d9eee9}
input,select{font:inherit;padding:8px;border:1px solid #9bb2ae;border-radius:6px;margin-bottom:10px;max-width:100%}
input{width:360px}div{max-height:68vh;overflow:auto;background:white;border-radius:10px}
table{width:100%;border-spacing:0;font-variant-numeric:tabular-nums}td,th{padding:10px;text-align:right;white-space:nowrap;border-bottom:1px solid #e6ebe8}
th{position:sticky;top:0;background:#104d49;color:white}td:first-child,th:first-child{text-align:left}td:first-child{min-width:250px;max-width:375px;white-space:normal}tr:hover{background:#eff8f5}
</style>
<header></header><main></main>
<input placeholder="查找商品名或完整商品编码" aria-label="查找商品"><select aria-label="排序字段"></select> <select aria-label="主图核对状态" id="proof"></select> <span></span>
<div><table><thead></thead><tbody></tbody></table></div>
<p>来源为罗盘商品列表的商品卡筛选。各商品人数存在重合，不能合计成全店人数。点击率与成交率按行计算。跨期归因可能导致成交人数多于点击人数。缺失项显示为 — 。金额单位为元，退款按支付时间统计。投放仅统计报表已列出的店铺被投消耗。此表不能证明单图增收或利润。</p>
<script>
const {name,summary:s,rows,shop,focus,links,stats}=${data};
const pick=q=>document.querySelector(q);
const add=(el,t,x)=>{const a=document.createElement(t);a.textContent=x??"";el.append(a);return a};
const n=x=>x==null?"—":x.toLocaleString("zh-CN"),money=x=>x==null?"—":"¥"+(x/100).toLocaleString("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2}),pct=x=>x==null?"—":(100*x).toFixed(2)+"%";
const main=pick("main");
add(pick("header"),"small","电商罗盘　/　"+s.from+" 至 "+s.to+"　/　经营基线");
add(pick("header"),"h1",name);
function cards(title,items){
 add(main,"h2",title);
 const section=add(main,"section");
 for(const [label,v,note] of items){const a=add(section,"article",label);add(a,"b",v);if(note)add(a,"small",note)}
}
if(shop)cards("全店 · 全部载体",[
 ["成交金额",money(shop.gmvFen),n(shop.orders)+" 单"],["商品曝光人数","约 "+n(shop.impressionsApprox),n(shop.clicks)+" 人点击"],
 ["曝光点击率",shop.ctrPct+"%","同行基准 "+shop.peerCtrPct+"%"],["点击成交率",shop.conversionPct+"%","同行基准 "+shop.peerConversionPct+"%"],
 ["退款率",shop.refundPct+"%","同行基准 "+shop.peerRefundPct+"%"]]);
cards("商品卡 · "+s.count+" 款商品",[
 ["成交金额",money(s.cardGmvFen),n(s.orders)+" 单"],["用户支付金额",money(s.paidFen)],["退款金额",money(s.refundFen)],
 ["已报告投放消耗",money(s.reportedSpendFen),s.missingSpend+" 款未报告"],["有曝光数据",n(s.count-s.missingTraffic),s.missingTraffic+" 款缺失"]]);
const labels={"pending-cover":"待核实整周封面","missing-evidence":"缺少主图证据",ambiguous:"多条候选",unmatched:"无匹配记录"};
const filter=pick("#proof");
filter.add(new Option("全部核对状态",""));
for(const [id,label] of Object.entries(labels))filter.add(new Option(label,id));
if(stats){
 cards("主图核对 · 已查 "+stats.inspected+" 份发布档案",[
 ["待核实整周封面",stats.pending],["缺少主图证据",stats.missing],["多条候选",stats.ambiguous],["无匹配记录",stats.unmatched]]);
 add(main,"p","标题匹配只提供查找线索。评分用于图片质检。只有同一商品编码经整周封面、价格、投放条件核实的相邻两周，才能进入效果比较。");
}
const target=rows.find(r=>r.listing===focus?.listing);
if(target)add(main,"aside","优先核查　"+target.title.slice(0,20)+"…　曝光 "+n(target.impressions)+" 人，点击率 "+pct(target.ctr)+"，点击成交率 "+pct(target.conversion)+"。非投放时段仅 "+focus.offAdPeriodImpressions+" 人曝光。建议先控制投放人群、出价、价格和促销，再比较主图。");
const fields=[["impressions","曝光人数",n],["clicks","点击人数",n],["ctr","点击率",pct],["buyers","成交人数",n],["conversion","点击成交率",pct],["orders","订单数",n],["gmv","成交金额",money],["refund","退款金额",money],["spend","投放消耗",money]];
const tr=add(pick("thead"),"tr");add(tr,"th","商品 / 编码");
for(const [k,t] of fields){add(tr,"th",t);add(pick("select"),"option","按"+t+"降序").value=k}
if(stats){add(tr,"th","主图核对");add(tr,"th","候选图评分")}
function render(){
 const body=pick("tbody"),k=pick("select").value,q=pick("input").value.trim();
 body.replaceChildren();
 const list=rows.filter(r=>(!filter.value||links[r.listing]?.status===filter.value)&&(r.title.includes(q)||r.listing.includes(q))).sort((a,b)=>(b[k]??-1)-(a[k]??-1));
 pick("span").textContent=list.length+" 款";
 for(const r of list){const tr=add(body,"tr"),td=add(tr,"td",r.title);add(td,"br");add(td,"small",r.listing);for(const [field,,format] of fields)add(tr,"td",format(r[field]));if(stats){add(tr,"td",labels[links[r.listing]?.status]);add(tr,"td",n(links[r.listing]?.score))}}
 pick("div").scrollTop=0;
}
filter.onchange=render;pick("input").oninput=render;pick("select").onchange=render;render();
</script></html>`);
  return file;
}
