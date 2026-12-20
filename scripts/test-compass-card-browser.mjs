// Isolated browser fixture. No profile reuse or outbound requests.
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {openCard,cardSnapshot,parseCardPage} from "./shop-study-card.mjs";
import {markAnalysis} from "../dist/src/browser/analysis-pace.js";
import {watchCompassAccess} from "./shop-study-signals.mjs";
import {week,join} from "../dist/src/autolist/shop-study-rules.js";
const shop={watermarkText:"测试专营店",shopCode:"09"},at=Date.now(),w=week(at);
const catalog={at,code:"09",shop:"test",rows:Array.from({length:26},(_,i)=>({id:String(900000000000000n+BigInt(i)),img:"https://example.org/p"+i,shop:"test"}))};
const origin="https://compass.jinritemai.com",landing="/shop/commodity/product-list",card="/shop/merchandise-traffic";
const base='<meta charset="utf-8"><div>'+shop.watermarkText+'</div><div>'+w.from.replaceAll("-","/")+" - "+w.to.replaceAll("-","/")+'</div>';
const header=["商品信息","商品卡用户支付金额","商品卡成交订单数","商品卡成交人数","商品卡曝光人数","商品卡点击人数","商品卡点击率(人数)","商品卡点击-成交转化率(人数)","上架时间","操作"];
// Aurora repeats every heading in a zero-height sizing row with a layout box.
const measure='<tr class="aurora-table-measure-row" aria-hidden="true">'+
  header.map(h=>'<td style="padding:0"><div style="height:0;overflow:hidden">'+h+'</div></td>').join("")+'</tr>';
function fixture(index){
  const rows=catalog.rows.slice(10*(index-1),10*index).map((r,i)=>{
    const fields=['<img src="'+r.img+'~tpl">ID: '+r.id,"¥0","0<br>-","0<br>-","100<br>持平",i+"<br>20%",i+"%","0%","2026/10/10","查看详情"];
    return '<tr class="aurora-table-row" data-row-key="'+r.id+'"><td>'+fields.join("</td><td>")+"</td></tr>";
  }).join("");
  return base+'<div class="aurora-table-container"><table><thead><tr><th>'+header.join("</th><th>")+
    '</th></tr></thead></table><table><tbody>'+measure+rows+'</tbody></table></div><ul class="aurora-pagination"><li>共26条</li>'+
    '<li class="aurora-pagination-item-active">'+index+'</li><li class="aurora-pagination-next" onclick="location.href=\'?p='+(index+1)+'\'">下一页</li></ul>';
}
const browser=await chromium.launch({headless:true});
try{
  const context=await browser.newContext({serviceWorkers:"block"}),guard=watchCompassAccess(context);
  const q=await context.newPage(),trace=[],visits=[];
  await context.route("**/*",route=>{
    const u=new URL(route.request().url());
    if(u.origin!==origin)return route.abort();
    visits.push(u.pathname);
    const html=u.pathname===landing?base+'<a data-subway-href="'+card+'" href="'+card+'">商品卡</a>':fixture(Number(u.searchParams.get("p")??1));
    return route.fulfill({contentType:"text/html",body:html});
  });
  await q.goto(origin+landing);
  markAnalysis(q,async(_,wait)=>trace.push(wait));
  const report=await openCard(q,shop,catalog,new AbortController().signal,guard);
  assert.deepEqual(visits,[landing,card,card,card]);
  assert.equal(report.total,26);
  assert.deepEqual(report.pages.map(p=>p.count),[10,10,6]);
  const matched=join(catalog,report);
  assert.equal(matched.filter(r=>r.signals.cardShow===100&&r.signals.cardOrders===0).length,26);
  assert.equal(matched.filter(r=>r.signals.cardClicks>0).length,23);
  assert.equal((await cardSnapshot(q,shop,w)).active,3);
  assert.ok(await q.locator("tbody tr.aurora-table-measure-row").evaluate(n=>
    n.getClientRects().length>0&&n.getBoundingClientRect().height===0&&n.cells.length===10&&n.innerText.includes("商品卡曝光人数")));
  // A genuine product with a missing ID must still fail validation.
  await q.locator("tbody tr.aurora-table-row").first().evaluate(n=>{
    n.removeAttribute("data-row-key");
    n.cells[0].lastChild.textContent="ID: -";
  });
  const broken=await cardSnapshot(q,shop,w);
  assert.equal(broken.data.length,6);
  assert.ok(broken.data[0].cover&&!broken.data[0].id);
  assert.throws(()=>parseCardPage(broken,3),/invalid card row/);
  assert.ok(trace.length>=6&&trace.every(s=>s.requested>=3000&&s.requested<=5000&&s.elapsed>=s.requested));
  console.log("Independent Compass card DOM, three pages, zero order data and serial pacing passed");
}finally{await browser.close()}
