import {week,chinaDay,priority} from "../dist/src/autolist/shop-study-rules.js";

const esc=s=>String(s??"—").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
export function render(shops,lookup,now){

  const rows=shops.flatMap(shop=>shop.rows.map(row=>({...row,code:shop.code,period:week(shop.at??now)}))
    .sort((a,b)=>priority(b)-priority(a)||Number(b.freshSale)-Number(a.freshSale)||(a.rank??Infinity)-(b.rank??Infinity)));
  const photos=rows.flatMap(r=>{
    const record=lookup(r.img);
    if(!record||!/^[a-f0-9]{64}$/.test(record.image))return [];
    const x=record.study;
    return ['<article><a href="covers/'+record.image+'"><img loading="lazy" width="246" height="246" src="covers/'+record.image+'"></a><div><small>'+
      esc(r.code+" 店 · "+r.id+" · "+x.style+" · "+x.layout)+'</small><h3>'+esc(x.headline||"未辨认主标题")+'</h3><b>'+
      esc(x.subtitle||"未辨认副标题")+'</b><p>'+esc(x.points.join(" · "))+'</p><p>'+esc(x.scene)+'</p><small>商品卡成交 '+
      esc(r.signals.cardOrders)+'　自然搜索成交 '+esc(r.signals.naturalSearchOrders)+'</small></div></article>'];
  });
  const table=rows.map(r=>"<tr>"+[r.code,r.id,r.name,r.period.from+" 至 "+r.period.to,chinaDay(r.created),chinaDay(r.listed),r.rank,r.sales,r.signals.cardOrders,
    r.signals.nonAdPeriodOrders,r.signals.naturalOrders,r.signals.searchOrders,r.signals.naturalSearchOrders]
    .map(x=>"<td>"+esc(x)+"</td>").join("")+"</tr>").join("");
  return '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>主图学习日报</title>'+
    '<style>body{font:15px/1.6 system-ui;background:#f6f5ef;color:#173634;margin:3vw}h1,h2,h3{line-height:1.2}article{display:flex;gap:24px;background:white;padding:1em;margin:1em 0}small{color:#476964}img{object-fit:contain}section{overflow:auto;max-height:75vh}table{border-collapse:collapse;font-size:13px;background:white}td,th{padding:7px;border-bottom:1px solid #ddd;white-space:nowrap}th{background:#184942;color:white;position:sticky;top:0}td:nth-child(3){min-width:230px;white-space:normal}</style>'+
    '<h1>主图学习日报 · '+chinaDay(now)+'</h1><p>商品管理 '+shops.length+'/20 店　罗盘 '+shops.filter(s=>s.compass!=null).length+'/20 店　去重链接 '+rows.length+' 条　已读图 '+photos.length+' 条</p>'+
    '<p>罗盘按各店采集日前七个完整自然日统计。非投放时段与渠道拆分采用不同口径，不可相加。横线表示未取到或未核实。历史累计销量只用于选样。当前首图不一定覆盖整个统计期。</p>'+
    '<h2>原图与本地识别结果</h2><p>识别结果可能含错字。只学习同类样本的结构特征，商品文案以飞书审核稿为准。</p>'+photos.join("")+
    '<h2>逐链接证据</h2><section><table><thead><tr>'+["店","商品编码","商品","统计周期","创建","上架","销量排名","累计销量","近七日商品卡单","非投放时段单","明确自然单","搜索单","明确自然搜索单"].map(s=>"<th>"+s+"</th>").join("")+
    "</tr></thead><tbody>"+table+"</tbody></table></section></html>";
}
