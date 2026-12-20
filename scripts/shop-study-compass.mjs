import {waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
import {assertDoudianAccess} from "../dist/src/browser/doudian-access-action.js";
import {checkResponse} from "./shop-study-signals.mjs";
import {channelCheckpoint,pendingReport} from "./shop-study-recovery.mjs";
import {day,week,channels,listingId,reviewCandidates} from "../dist/src/autolist/shop-study-rules.js";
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
export function missingListEvidence(t,shop,w,card=true){
  const signals={shop:t.split("\n").map(x=>x.trim()).includes(shop.watermarkText),
    begin:t.includes(slash(w.from)),end:t.includes(slash(w.to)),orders:!card||t.includes("成交订单数")};
  return Object.keys(signals).filter(k=>!signals[k]);
}
export function emptyCard(url,value,body,shop,w){
  period(url,w);
  const q=url.searchParams,page=value?.page_result;
  return q.get("content_type")==="4"&&q.get("sale_type")==="1"&&q.get("terminal_type")==="0"&&
    page?.page_no===1&&page.total===0&&Array.isArray(value.data)&&!value.data.length&&
    [value.code,value.status_code,value.base_resp?.status_code].every(x=>x===undefined||x===0)&&
    !missingListEvidence(body,shop,w,false).length&&body.split("\n").some(x=>x.trim()==="暂无数据")&&
    !/加载失败|服务异常|无权限|权限不足|网络异常/.test(body);
}
async function verify(q,shop,w,card=true){
  const until=Date.now()+18000;
  for(;;){
    await assertDoudianAccess(q);
    if(!paths(q,"/shop/commodity/product-list"))throw Error(q.url().includes("/login")?"login required":"wrong page");
    const t=await q.locator("body").innerText();
    const absent=missingListEvidence(t,shop,w,card);
    if(!absent.length)return;
    if(Date.now()>=until)throw Error("unverified compass "+absent.join("+"));
    await q.waitForTimeout(900);
  }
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
    function identity(){
      const u=new URL(d.url());
      if(u.pathname.includes("/login"))throw Error("login required");
      if(!paths(d,"/shop/product-detail")||u.searchParams.get("product_id")!==row.id||u.searchParams.get("shop_id")!==store)
        throw Error("detail identity mismatch");
    }
    identity();
    const tab=d.getByText("按流量渠道",{exact:true});
    try{await tab.waitFor({timeout:22000})}catch(error){
      if(error.name!=="TimeoutError")throw error;
      signal.throwIfAborted();
      await assertDoudianAccess(d);
      identity();
      const t=await d.locator("body").innerText();
      if(/登录后|请登录|登录已失效/.test(t))throw Error("login required");
      return {unavailable:"missing-tab"};
    }
    identity();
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
    identity();
    const after=await d.locator("body").innerText();
    if(!after.includes(slash(w.from))||!after.includes(slash(w.to)))throw Error("detail period changed");
    const bySource=await traffic(d);
    if(bySource.some(r=>r[0].includes("投放时段")))throw Error("flow tab unchanged");
    const metrics=channels(timed,bySource,row.cardOrders,natural);
    return bySource.length?{metrics}:{unavailable:"no-breakdown"};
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

const isCard=r=>paths(r,endpoint)&&new URL(r.url()).searchParams.get("content_type")==="4";
// The manual recovery window must confirm the actual product-card response.
// A healthy Compass landing page alone cannot clear an API-level limit.
export async function cardView(q,shop,w,signal,guard=async()=>{}){
  await step(q,signal,"open-products");
  await guard();
  await q.goto(origin+"/shop/commodity/product-list",{waitUntil:"domcontentloaded",timeout:25000});
  const radio=q.locator("label").getByText("商品卡",{exact:true});
  await radio.waitFor();
  await step(q,signal,"select-card");
  // The initial all-content tab can omit order metrics. Verify them on
  // the card view and its response before sorting or accepting any rows.
  await verify(q,shop,w,false);
  await guard();
  const [first]=await Promise.all([q.waitForResponse(isCard,{timeout:22000}),radio.click()]);
  await assertDoudianAccess(q);
  if(!first.ok())checkResponse({},first.status());
  const view=new URL(first.url()),initial=await first.json();
  period(view,w);
  const pageInfo=initial?.page_result;
  if(view.searchParams.get("sale_type")!=="1"||view.searchParams.get("terminal_type")!=="0")throw Error("unexpected card view");
  checkResponse(initial,first.status());
  if(!pageInfo||pageInfo.page_no!==1||!Number.isSafeInteger(pageInfo.total)||pageInfo.total<0||!Array.isArray(initial.data)||
    (pageInfo.total>0&&!initial.data.length)||initial.data.length>pageInfo.total)
    throw Error("unconfirmed initial card list");
  if(pageInfo.total===0){
    await step(q,signal,"confirm-empty");
    await verify(q,shop,w,false);
    if(!emptyCard(view,initial,await q.locator("body").innerText(),shop,w))throw Error("unconfirmed empty card view");
    return "empty";
  }
  await guard();
  await verify(q,shop,w,false);
  return "available";
}

export async function collectCompass(p,shop,signal){
  const at=Date.now(),w=week(at),code=shop.shopCode;
  const catalog=load(snapshotPath("catalog",code,at));
  if(!catalog||catalog.code!==code||!catalog.shop||!catalog.rows.every(r=>r.shop===catalog.shop))
    throw Error("catalog required");
  await step(p,signal,"open-compass");
  const [q]=await Promise.all([p.waitForEvent("popup",{timeout:16000}),p.locator('[aria-label="电商罗盘"]').click()]);
  q.setDefaultTimeout(12000);
  await q.waitForLoadState("domcontentloaded");
  await step(q,signal);
  await q.getByText(shop.watermarkText,{exact:true}).first().waitFor();
  const menu=q.locator('[data-subway-href="/shop/commodity/product-list"]').first();
  await menu.waitFor();
  if(await cardView(q,shop,w,signal)==="empty")
    return {at,code,shop:catalog.shop,...w,total:0,pages:[{page:1,count:0}],rows:[],details:0,emptyConfirmed:true};
  const header=q.locator("th:visible").filter({hasText:"成交订单数"});
  const rows=[],ids=new Set(),gaps=[];
  let total,details=0,prior=Infinity;
  const pages=[];
  const recent=new Set();
  for(let days=1;days<=7;days++){
    const past=load(snapshotPath("compass",code,at-days*day));
    for(const row of past?.rows??[])if("naturalSearchOrders" in row)recent.add(row.id);
  }
  for(let i=1;;i++){
    await step(q,signal,i===1?"sort-orders":"next-page");
    try{await verify(q,shop,w)}catch(error){
      if(error.message!=="unverified compass orders"||i!==1)throw error;
      return pendingReport(catalog,at,"missing-orders");
    }
    const [r]=await Promise.all([q.waitForResponse(resp=>isCard(resp)&&new URL(resp.url()).searchParams.get("sort_field")==="pay_cnt"),
      i===1?header.click():q.locator('li[title="下一页"]').click()]);
    if(!r.ok())checkResponse({},r.status());
    const u=new URL(r.url()),v=await r.json();
    period(u,w);
    checkResponse(v,r.status());
    const page=v.page_result;
    if(!page||!Array.isArray(v.data)||!Number.isSafeInteger(page.page_size)||page.page_size<1)throw Error("invalid card page");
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
      const cached=await channelCheckpoint(key,load(rel),()=>detail(q,shop,w,catalog.shop,row,signal));
      signal.throwIfAborted();
      save(rel,cached);
      if(cached.unavailable){
        gaps.push({id:row.id,reason:cached.unavailable});
        continue;
      }
      details++;
      Object.assign(row,cached.metrics);
    }
    if(!prior||ids.size===total)break;
  }
  return {at,code,shop:catalog.shop,...w,total,pages,rows,details,gaps};
}
