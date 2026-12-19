import {waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
import {assertDoudianAccess} from "../dist/src/browser/doudian-access-action.js";
import {day,week,channels,listingId,reviewCandidates,detailMatches} from "../dist/src/autolist/shop-study-rules.js";
import {load,save,snapshotPath} from "./shop-study-collect.mjs";

const origin="https://compass.jinritemai.com";
const endpoint="/compass_api/shop/product/product/product_list";
const slash=d=>d.replaceAll("-","/");
const paths=(p,route)=>{const u=new URL(p.url());return u.origin===origin&&u.pathname===route};
async function step(page,signal,name){
  await waitForAnalysis(page,name);
  signal.throwIfAborted();
  await assertDoudianAccess(page);
  if(page.url().includes("/login"))throw Error("login required");
}
function period(url,w){
  for(const [k,d] of [["begin_date",w.from],["end_date",w.to]])
    if(url.searchParams.get(k)!==slash(d)+" 00:00:00")throw Error("compass period mismatch");
}
async function verify(q,shop,w){
  await assertDoudianAccess(q);
  if(!paths(q,"/shop/commodity/product-list"))throw Error(q.url().includes("/login")?"login required":"wrong page");
  const t=await q.locator("body").innerText();
  if(!t.split("\n").includes(shop.watermarkText)||!t.includes(slash(w.from))||!t.includes(slash(w.to))||!t.includes("成交订单数"))
    throw Error("unverified compass shop or week");
}
async function traffic(page){
  return page.locator("tr:visible").evaluateAll(ns=>ns.flatMap(n=>{
    const td=Array.from(n.querySelectorAll("td"));
    const indent=td[0]?.querySelector('[class*="indent-level-"]')?.className.match(/indent-level-(\d+)/);
    if(!indent||td.length!==8)return [];
    const val=i=>{const x=td[i].innerText.trim().split("\n")[0].replaceAll(",","");return /^\d+$/.test(x)?Number(x):null};
    return [[td[0].innerText.trim(),Number(indent[1]),val(1),val(2),val(6)]];
  }));
}
async function detail(q,shop,w,store,row,signal){
  const button=q.locator("tr:visible").filter({hasText:row.id}).getByText("查看详情",{exact:true});
  await step(q,signal,"open-detail");
  await verify(q,shop,w);
  const [d]=await Promise.all([q.waitForEvent("popup",{timeout:15000}),button.click()]);
  try{
    await d.waitForLoadState("domcontentloaded",{timeout:18000});
    await step(d,signal);
    const u=new URL(d.url());
    if(!paths(d,"/shop/product-detail")||u.searchParams.get("product_id")!==row.id||u.searchParams.get("shop_id")!==store)
      throw Error("detail identity mismatch");
    const tab=d.getByText("按流量渠道",{exact:true});
    await tab.waitFor({timeout:9500});
    const text=await d.locator("body").innerText();
    if(!text.includes(slash(w.from))||!text.includes(slash(w.to))||!text.includes("商品成交订单数")||
       !text.includes("商品点击次数"))throw Error("detail date or fields missing");
    const timed=await traffic(d);
    const natural=text.includes("搜索整体仅展示自然数据");
    await step(d,signal,"switch-traffic-channel");
    await tab.click();
    await d.waitForFunction(()=>[...document.querySelectorAll('tr')].some(n=>n.innerText.includes("按流量渠道")&&
      Array.from(n.querySelectorAll("input:checked")).some(x=>x.closest("label")?.innerText.includes("按流量渠道"))),null,{timeout:7000});
    await step(d,signal);
    const bySource=await traffic(d);
    if(bySource.some(r=>r[0].includes("投放时段")))throw Error("flow tab unchanged");
    return channels(timed,bySource,row.cardOrders,natural);
  }finally{if(!signal.aborted){await waitForAnalysis(d,"close-detail");await d.close().catch(()=>{})}}
}
function readRow(raw){
  const cells=raw.cell_info,product=cells.product_info;
  const id=product.product_id_value.value.value_str;
  const cover=new URL(product.product_image_value.value.value_str).pathname.split("/").pop().split("~")[0];
  const get=k=>cells[k]?.[k+"_index_values"]?.index_values?.value?.value??null;
  const cardOrders=get("pay_cnt");
  if(!listingId(id)||!cover||cardOrders!==null&&(!Number.isSafeInteger(cardOrders)||cardOrders<0))throw Error("invalid order count");
  return {id,cover,cardOrders,cardClicks:get("product_click_ucnt"),cardShow:get("product_show_ucnt"),adCost:get("ad_costed_amt")};
}

export async function collectCompass(p,shop,signal){
  const at=Date.now(),w=week(at),code=shop.shopCode;
  const catalog=load(snapshotPath("catalog",code,at));
  if(!catalog)throw Error("catalog required");
  await step(p,signal,"open-compass");
  const [q]=await Promise.all([p.waitForEvent("popup",{timeout:16000}),p.locator('[aria-label="电商罗盘"]').click()]);
  q.setDefaultTimeout(12000);
  await q.waitForLoadState("domcontentloaded");
  await step(q,signal);
  await q.getByText(shop.watermarkText,{exact:true}).first().waitFor();
  const menu=q.locator('[data-subway-href="/shop/commodity/product-list"]').first();
  await menu.waitFor();
  await step(q,signal,"open-products");
  await q.goto(origin+"/shop/commodity/product-list",{waitUntil:"domcontentloaded",timeout:25000});
  const radio=q.locator("label").getByText("商品卡",{exact:true});
  await radio.waitFor();
  await step(q,signal,"select-card");
  await verify(q,shop,w);
  const isCard=r=>paths(r,endpoint)&&new URL(r.url()).searchParams.get("content_type")==="4";
  await Promise.all([q.waitForResponse(isCard),radio.click()]);
  const header=q.locator("th:visible").filter({hasText:"成交订单数"});
  const rows=[],ids=new Set();
  let total,details=0,prior=Infinity;
  const pages=[];
  const recent=new Set();
  for(let days=1;days<=7;days++){
    const past=load(snapshotPath("compass",code,at-days*day));
    for(const row of past?.rows??[])if("naturalSearchOrders" in row)recent.add(row.id);
  }
  for(let i=1;;i++){
    await step(q,signal,i===1?"sort-orders":"next-page");
    await verify(q,shop,w);
    const [r]=await Promise.all([q.waitForResponse(resp=>isCard(resp)&&new URL(resp.url()).searchParams.get("sort_field")==="pay_cnt"),
      i===1?header.click():q.locator('li[title="下一页"]').click()]);
    const u=new URL(r.url()),v=await r.json();
    period(u,w);
    const page=v.page_result;
    if(!r.ok()||u.searchParams.get("sale_type")!=="1"||u.searchParams.get("terminal_type")!=="0"||
       page.page_no!==i||!Number.isSafeInteger(page.total)||page.total<0||
       v.data.length!==Math.min(page.page_size,page.total-(i-1)*page.page_size))throw Error("inconsistent card list");
    total??=page.total;
    if(total!==page.total)throw Error("changed list");
    await q.locator('th[aria-sort="descending"]:visible').filter({hasText:"成交订单数"}).waitFor();
    await verify(q,shop,w);
    const batch=v.data.map(readRow);
    pages.push({page:i,count:batch.length});
    if(batch.length)await q.locator("tr:visible").filter({hasText:batch[0].id}).first().waitFor();
    for(const row of batch){
      if(ids.has(row.id)||(row.cardOrders??0)>prior)throw Error("duplicate or unsorted compass listing");
      ids.add(row.id);
      prior=row.cardOrders??0;
      if(prior>0)rows.push(row);
    }
    // Checkpoint each verified detail. A long shop can span multiple idle windows.
    for(const row of reviewCandidates(batch,catalog.rows,recent)){
      const listing=catalog.rows.find(r=>r.id===row.id);
      if(listing.img.split("/").pop()!==row.cover)continue;
      const rel="channel/"+w.to+"/"+code+"/"+row.id+".json";
      const key={shop:catalog.shop,...w,id:row.id,cover:row.cover,cardOrders:row.cardOrders};
      let cached=load(rel);
      if(!detailMatches(key,cached)){
        const metrics=await detail(q,shop,w,catalog.shop,row,signal);
        signal.throwIfAborted();
        cached={...key,metrics};
        save(rel,cached);
      }
      details++;
      Object.assign(row,cached.metrics);
    }
    if(!prior||ids.size===total)break;
  }
  return {at,code,shop:catalog.shop,...w,total,pages,rows,details};
}
