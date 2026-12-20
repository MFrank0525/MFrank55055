import {week,chinaDay,compareStudy} from "../dist/src/autolist/shop-study-rules.js";
import {trafficView,rate} from "./shop-study-engagement-report.mjs";

const esc=s=>String(s??"—").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const reasons={"headline-role":"主标题包含不适用的标记或无法识别","subtitle-role":"副标题疑似厂家名称、规格或角标",
  "no-text":"未获取独立文字结果","headline-unconfirmed":"两次识别未能确认主标题",
  "subtitle-unconfirmed":"两次识别未能确认副标题","layout-conflict":"标题位置与版式标注冲突","points-role":"卖点疑似规格、角标或重复文字",
  "points-unconfirmed":"独立识别未确认完整卖点"};
function signals(x){
  const s=x.signals;
  const paid=s.cardOrders>0;
  return {paid,fresh:paid&&!!x.fresh,natural:paid&&(s.naturalOrders>0||s.naturalSearchOrders>0),
    search:paid&&(s.searchOrders>0||s.naturalSearchOrders>0),direct:paid&&s.naturalSearchOrders>0,
    ...x.traffic.flags};
}
const filters={paid:"只看成交链接",fresh:"新上且成交",natural:"自然流量成交",search:"搜索成交",direct:"明确自然搜索成交",
  exposed:"有曝光",clicked:"有点击",noOrder:"有点击且零单",noClick:"有曝光且零点击"};
const style=`
*{box-sizing:border-box}body{font:15px/1.6 system-ui;color:#19372f;background:#f6f5ef;margin:3vw auto;padding:0 3vw;max-width:1240px}
h1,h2,h3{line-height:1.25}h2{margin-top:2rem}small,aside{color:#49675f}a{color:#075a46}
nav{display:flex;gap:10px;flex-wrap:wrap;align-items:center;padding:12px 0}
nav a,label{border:1px solid #bfcfc8;background:white;padding:6px 10px;border-radius:6px;text-decoration:none}
label{display:inline-block;margin:0 8px 7px 0;cursor:pointer}input{accent-color:#12644c}
body:has(#disputed:checked) article:not([data-status=disputed]){display:none}
${Object.keys(filters).map(k=>"body:has(#filter-"+k+":checked) article[data-"+k+"=no]{display:none}").join("")}
.overview td:nth-child(3){min-width:0}.overview td:first-child{font-weight:bold}
figure{margin:0}.details{font-size:13px;color:#45665b}.proof{border-left:3px solid #b5c7ba;padding-left:10px}
article{display:flex;gap:24px;background:white;padding:18px;margin:16px 0;border:1px solid #e0e5df;border-radius:12px;overflow-wrap:anywhere}
article h3{margin:14px 0 6px}article p{margin:8px 0}article a{flex-shrink:0}img{object-fit:contain;max-width:100%;height:auto;border-radius:6px}
strong{color:#12644c}article[data-status=disputed] strong{color:#99451a}article[data-status=waiting] strong{color:#5c635e}
section{overflow:auto;max-height:75vh}table{border-collapse:collapse;font-size:13px;background:white}
td,th{padding:8px;border-bottom:1px solid #ddd;white-space:nowrap}th{background:#184942;color:white;position:sticky;top:0}
td:nth-child(3){min-width:230px;white-space:normal}
@media(max-width:690px){article{display:block}img{width:100%}body{font-size:14px}}
`;
export function render(shops,lookup,now,review=()=>undefined){
  const prepared=shops.map(shop=>({...shop,rows:shop.rows.map(row=>{
    const signals=shop.compass!=null?row.signals:{};
    return {...row,signals,traffic:trafficView(signals),code:shop.code,ready:shop.compass!=null||shop.deferred,period:week(shop.at??now)};
  }).sort(compareStudy)}));
  const rows=prepared.flatMap(shop=>shop.rows);
  const counts={usable:0,disputed:0,waiting:0};
  const progress=prepared.map(shop=>{
    const verified=shop.compass!=null;
    const n=k=>{
      if(!verified)return "—";
      if(["exposed","clicked","noOrder","noClick"].includes(k)&&!shop.rows.some(r=>{
        const t=r.traffic;
        if(t.conflict)return false;
        if(k==="exposed")return t.show!=null;
        if(k==="noClick")return t.show!=null&&t.clicks!=null;
        return (k!=="noOrder"||t.knownOrders)&&(t.clicks!=null||t.clickCount!=null);
      }))return "—";
      const found=shop.rows.filter(r=>signals(r)[k]).length;
      return shop.channelGaps&&["natural","search","direct"].includes(k)?(found?"≥"+found:"—"):found;
    };
    return "<tr>"+[shop.code,shop.rows.filter(r=>r.rank).length,shop.rows.filter(r=>r.fresh).length,
      ...Object.keys(filters).map(n)].map(x=>"<td>"+esc(x)+"</td>").join("")+"</tr>";
  }).join("");
  const photos=rows.flatMap(r=>{
    if(!r.ready)return [];
    const record=lookup(r.img);
    if(!record||!/^[a-f0-9]{64}$/.test(record.image))return [];
    const v=review(record),x=v?.confirmedStudy??record.study;
    const kind=!v?"waiting":v.usable?"usable":"disputed";
    counts[kind]++;
    const reread=v?.second==="approved"?"复看后通过，原疑点为"+reasons[v.reason]+"。":
      v?.second==="unconfirmed"?"复看仍未确认。":v?.second==="deferred"?"复看稍后重试。":"";
    const tag=!v?"待独立复核":v.usable?"文字复核通过"+(v.removed?" · 排除 "+v.removed+" 条重复、无关或未核实文字":""):
      "暂不使用 · "+(reasons[v.reason]??"标注待核对");
    return [{
      code:r.code,flags:signals(r),
      html:`<article data-status="${kind}" ${Object.entries(signals(r)).map(([k,v])=>'data-'+k+'="'+(v?"yes":"no")+'"').join(" ")}>
        <a href="covers/${record.image}"><img loading="lazy" width="254" height="254" alt="查看本机原图" src="covers/${record.image}"></a>
        <div><small>${esc(r.code)} 店 · ${esc(r.id)} · ${esc(x.style)} · ${esc(x.layout)}</small>
        <div class="details">${r.fresh?"近 30 日创建并上架":"存量或重新上架"} · ${r.rank?"销量第 "+esc(r.rank)+" 名":"销量前 200 之外"} · ${esc(x.setting)} · ${esc(x.cue)}</div>
        <h3>${esc(x.headline||"未辨认主标题")}</h3><b>${esc(x.subtitle||"未辨认副标题")}</b>
        <p class="proof">卖点　${esc((v?.usable?v.points:x.points).join(" · ")||"未辨认")}</p><p>${esc(x.scene)}</p>
        <p><strong>${esc(reread+tag)}</strong></p>
        ${v?.confirmedStudy?"<details><summary>第一次识别记录</summary><p>"+esc([record.study.layout,record.study.headline,record.study.subtitle,...record.study.points].join(" · "))+"</p></details>":""}
        <p class="details">商品卡曝光人数 ${esc(r.traffic.show)}　点击人数 ${esc(r.traffic.clicks)}　人数点击率 ${rate(r.traffic.ctr)}　点击次数 ${esc(r.traffic.clickCount)}${r.traffic.conflict?"　指标冲突，待核":""}</p>
        <small>商品卡成交 ${esc(r.signals.cardOrders)}　自然成交 ${esc(r.signals.naturalOrders)}　搜索成交 ${esc(r.signals.searchOrders)}　自然搜索成交 ${esc(r.signals.naturalSearchOrders)}</small>
        </div></article>`
    }];
  });
  const table=rows.map(r=>"<tr>"+[r.code,r.id,r.name,r.period.from+" 至 "+r.period.to,chinaDay(r.created),chinaDay(r.listed),r.rank,r.sales,r.signals.cardOrders,
    r.traffic.show,r.traffic.clicks,rate(r.traffic.ctr),r.traffic.clickCount,r.traffic.conflict?"指标冲突，待核":
    r.traffic.show==null||r.traffic.clicks==null?"人数缺失":"人数齐全",
    r.signals.nonAdPeriodOrders,r.signals.naturalOrders,r.signals.searchOrders,r.signals.naturalSearchOrders]
    .map(x=>"<td>"+esc(x)+"</td>").join("")+"</tr>").join("");
  const controls=Object.entries(filters).map(([k,label])=>
    '<label><input type="checkbox" id="filter-'+k+'"> '+label+'（'+photos.filter(p=>p.flags[k]).length+'）</label>').join("");
  const ids=shops.filter(shop=>photos.some(x=>x.code===shop.code)).map(shop=>esc(shop.code));
  const cards=ids.map(code=>'<h2 id="shop-'+code+'">'+code+' 店</h2>'+photos.filter(x=>x.code===code).map(x=>x.html).join("")+'<a href="#top">返回页首</a>').join("");
  return '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>主图学习日报</title>'+
    '<style>'+style+'</style><body id="top">'+
    '<h1>主图学习日报 · '+chinaDay(now)+'</h1><p>商品管理 '+shops.length+'/20 店　罗盘 '+shops.filter(s=>s.compass!=null).length+'/20 店　去重链接 '+rows.length+' 条　已读图 '+photos.length+' 条　单图格式异常隔离 '+shops.reduce((n,s)=>n+(s.isolated??0),0)+' 条</p>'+
    shops.filter(s=>s.deferred||s.channelGaps).map(s=>"<p>"+esc(s.code)+" 店"+
      (s.deferred?"罗盘暂不可用，仅学习已核实的商品主图。":esc(s.channelGaps)+" 条链接缺少渠道明细，仅计已核实成交。")+"缺失项不作零成交处理。</p>").join("")+
    '<p>按链接统计，文字复核通过 '+counts.usable+' 条，暂不使用 '+counts.disputed+' 条，待复核 '+counts.waiting+' 条。训练按图片去重，复核通过不代表已训练或已用于生产。</p>'+
    '<section><table class="overview"><thead><tr>'+["店","销量前 200","新上","近七日成交","新上且成交","自然","搜索","明确自然搜索","有曝光","有点击","有点击且零单","有曝光且零点击"].map(x=>"<th>"+x+"</th>").join("")+'</tr></thead><tbody>'+progress+'</tbody></table></section>'+
    '<p>上表按商品链接计数。新上指近 30 日内创建并上架。自然与搜索可能重叠。自然搜索仅计入罗盘明确标注的自然搜索成交。</p>'+
    '<nav>'+ids.map(code=>'<a href="#shop-'+code+'">'+code+' 店</a>').join("")+'<a href="#records">逐链接证据</a><a href="专项学习核验.md">专项权重核验</a></nav>'+
    '<aside>罗盘按各店采集日前七个完整自然日统计。非投放时段与渠道拆分采用不同口径，不可相加。横线表示未取到或未核实。历史累计销量只用于选样。当前首图不一定覆盖整个统计期。</aside>'+
    '<p>人数点击率为点击人数除以曝光人数。点击次数另列，不能替代点击人数。有点击包括已核实的点击人数或次数大于零，零单要求订单数明确为零。指标冲突的链接保留原数，排除在曝光和点击筛选之外。</p>'+
    '<h2>原图与本地识别结果</h2><p>低成交时，可对照有点击和有曝光却无点击的同类链接。曝光和点击也受流量来源、展示位置及价格影响，不能单独证明标题或图片质量。</p><p>识别结果可能含错字。只学习同类样本的结构特征，商品文案以飞书审核稿为准。</p>'+
    '<p>筛选仅作用于已读原图。可多选，显示同时满足全部条件的链接。括号中为各条件单独命中的数量。</p>'+
    controls+'<label><input type="checkbox" id="disputed"> 只看标注疑点（'+counts.disputed+'）</label>'+cards+
    '<h2 id="records">逐链接证据</h2><section><table><thead><tr>'+["店","商品编码","商品","统计周期","创建","上架","销量排名","累计销量","近七日商品卡单","商品卡曝光人数","商品卡点击人数","人数点击率","商品卡点击次数","核对情况","非投放时段单","明确自然单","搜索单","明确自然搜索单"].map(s=>"<th>"+s+"</th>").join("")+
    "</tr></thead><tbody>"+table+"</tbody></table></section></body></html>";
}
