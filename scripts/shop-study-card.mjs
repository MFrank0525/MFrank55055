// Independent 商品卡 panel. Use the visible product table, not the chart,
// totals or change percentages printed below each count.
import {listingId,week,chinaDay,join} from "../dist/src/autolist/shop-study-rules.js";
import {waitForAnalysis} from "../dist/src/browser/analysis-pace.js";
import {assertDoudianWorkspace} from "../dist/src/browser/doudian-access-action.js";
import {isDoudianLoginPageText} from "../dist/src/business/publish-from-spu/publish-rules.js";
import {revisitCompass} from "./shop-study-revisit.mjs";

const origin="https://compass.jinritemai.com",route="/shop/merchandise-traffic";
export const onCard=q=>{const u=new URL(q.url());return u.origin===origin&&u.pathname===route};
export const cardMenu=q=>q.locator('[data-subway-href="'+route+'"]').filter({visible:true,hasText:/^\s*商品卡\s*$/});
export const canRevisit=e=>e.message==="card view not loaded";
const count=raw=>{
  const line=raw?.split("\n")[0].trim();
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(line))return null;
  const n=Number(line.replaceAll(",",""));
  return Number.isSafeInteger(n)?n:null;
};
export function parseCardPage(v,index){
  const visibleOnly=v?.noPager===true&&v.active===null&&v.total===null&&index===1;
  if(!v?.shop||!v.period||!v.data?.length||v.ambiguous||!visibleOnly&&
    (v.active!==index||!Number.isSafeInteger(v.total)||v.total<1||v.data.length>v.total))
    throw Error("unverified card page");
  const column=(name,optional=false)=>{
    const i=v.headers.indexOf(name);
    if((i<0&&!optional)||v.headers.lastIndexOf(name)!==i)throw Error("ambiguous card columns");
    return i;
  };
  const show=column("商品卡曝光人数"),clicks=column("商品卡点击人数");
  const orders=column("商品卡成交订单数",true),events=column("商品卡点击次数",true);
  if(column("商品信息")!==0)throw Error("unverified card product");
  const rows=v.data.map(({id,cover,cells})=>{
    if(!listingId(id)||!cover||cells.length!==v.headers.length)throw Error("invalid card row");
    return {id,cover,cardOrders:count(cells[orders]),cardShow:count(cells[show]),
      cardClicks:count(cells[clicks]),cardClickCount:count(cells[events])};
  });
  return {page:index,total:v.total,visibleOnly,rows};
}

export function cardReport(pages,catalog,at){
  const total=pages[0]?.total,rows=pages.flatMap(p=>p.rows);
  const visibleOnly=pages.length===1&&pages[0].visibleOnly&&total===null;
  if((!visibleOnly&&!total)||pages.some((p,i)=>p.page!==i+1||p.total!==total||!p.rows.length)||
    (!visibleOnly&&rows.length!==total)||new Set(rows.map(r=>r.id)).size!==rows.length)throw Error("inconsistent card pagination");
  const data={source:"merchandise-traffic",catalogAt:catalog.at,at,code:catalog.code,shop:catalog.shop,...week(at),
    total,visibleOnly:!!visibleOnly,pages:pages.map(p=>({page:p.page,count:p.rows.length})),details:0,
    rows:rows.filter(r=>[r.cardOrders,r.cardShow,r.cardClicks,r.cardClickCount].some(Number.isSafeInteger))};
  if(!fromCardCache(data,catalog,at))throw Error("unmatched card report");
  return data;
}

export function fromCardCache(data,catalog,now=Date.now()){
  if(!data||!catalog||!catalog.shop||data.source!=="merchandise-traffic"||data.catalogAt!==catalog.at||
    !Number.isSafeInteger(data.at)||data.at<catalog.at||data.at>now||chinaDay(data.at)!==chinaDay(now)||
    !Array.isArray(data.pages)||!data.pages.length||data.pages.some((p,i)=>p.page!==i+1||!Number.isSafeInteger(p.count)||p.count<1))return false;
  const seen=data.pages.reduce((n,p)=>n+p.count,0);
  if(data.rows?.length>seen||(data.visibleOnly?data.total!==null||data.pages.length!==1:seen!==data.total))return false;
  try{return join(catalog,data).some(r=>r.signals.cardShow!=null||r.signals.cardClicks!=null)}
  catch{return false}
}

// Return only the dimensions needed for a keyed join. Do not log the body,
// listing title, shop name, account, query strings or cookies.
export async function cardSnapshot(q,shop,w){
  return q.evaluate(({store,from,to})=>{
    const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=="hidden";
    const all=(scope,selector)=>[...scope.querySelectorAll(selector)].filter(visible);
    const text=document.body.innerText;
    const identity={shop:text.split("\n").some(v=>v.trim()===store),period:text.includes(from)&&text.includes(to)};
    const heads=all(document,"thead").filter(n=>n.innerText.includes("商品卡曝光人数")&&n.innerText.includes("商品卡点击人数"));
    if(heads.length!==1)return {...identity,ambiguous:heads.length>1,
      empty:!heads.length&&all(document,'[class*="table-placeholder"]').some(n=>n.innerText.includes("暂无数据"))};
    const headers=all(heads[0],"th").map(n=>n.innerText.replace(/\s+/g,""));
    const scope=heads[0].closest('[class*="-table-container"]')??heads[0].closest("table");
    // Aurora inserts a zero-height copy of the headings in tbody. It still
    // has a client rect. Exclude only the sizing row, never a malformed item.
    const lines=all(scope,"tbody tr").filter(n=>n.cells.length===headers.length&&
      !n.matches('tr.aurora-table-measure-row[aria-hidden="true"]:not([data-row-key])'));
    const data=lines.map(n=>{
      const first=n.cells[0],ids=first.innerText.match(/\b\d{15,24}\b/g);
      const img=first.querySelector("img")?.src;
      return {id:ids?.length===1?ids[0]:null,
        cover:img?.startsWith("https://")?new URL(img).pathname.split("/").pop().split("~")[0]:null,
        cells:[...n.cells].map((c,i)=>i&&/^商品卡(?:成交订单数|曝光人数|点击人数|点击次数)$/.test(headers[i])?c.innerText.trim():"")};
    });
    const paging=all(document,'.aurora-pagination');
    const summary=paging.length===1?paging[0].innerText.match(/共\s*([\d,]+)\s*条/):null;
    const active=paging.length===1?all(paging[0],".aurora-pagination-item-active"):[];
    return {...identity,headers,data,noPager:paging.length===0,total:summary?Number(summary[1].replaceAll(",","")):null,
      active:active.length===1?Number(active[0].innerText):null,
      empty:!lines.length&&scope.innerText.includes("暂无数据"),ambiguous:paging.length>1};
  },{store:shop.watermarkText,from:w.from.replaceAll("-","/"),to:w.to.replaceAll("-","/")});
}

async function safe(q,shop,signal,guard){
  signal.throwIfAborted();
  await guard();
  await assertDoudianWorkspace(q.context());
  const url=new URL(q.url());
  if(url.pathname.includes("/login"))throw Error("login required");
  if(url.origin!==origin||!url.pathname.startsWith("/shop"))throw Error("wrong page");
  const text=await q.locator("body").innerText({timeout:4000});
  if(isDoudianLoginPageText(text)||/登录已失效|请重新登录|请登录/.test(text))throw Error("login required");
  if(/无权限|权限不足|无权访问|访问受限/.test(text))throw Error("compass_permission_denied");
  if(!text.split("\n").some(line=>line.trim()===shop.watermarkText))throw Error("stale shop");
  if(await q.locator('[role="dialog"]:visible,[aria-modal="true"]:visible').count())throw Error("unverified card dialog");
  signal.throwIfAborted();
}

const nextPage=async(q,index)=>{
  const pager=q.locator(".aurora-pagination:visible");
  const next=pager.locator("li.aurora-pagination-next:not(.aurora-pagination-disabled)");
  if(await pager.count()!==1||await next.count()!==1||
    await pager.locator(".aurora-pagination-item-active").innerText()!==String(index))throw Error("unverified card next");
  await next.click({timeout:6000});
};

export async function readCard(q,shop,catalog,signal,guard,io={}){
  if(!catalog||catalog.code!==shop.shopCode||!catalog.shop)throw Error("catalog required");
  const pages=[],seen=new Set(),at=Date.now(),w=week(at);
  const read=io.read??cardSnapshot,wait=io.wait??waitForAnalysis;
  const check=async()=>{
    signal.throwIfAborted();
    if(!onCard(q))throw Error("wrong page");
    await guard();
    if(!io.read)await safe(q,shop,signal,guard);
    signal.throwIfAborted();
  };
  let last;
  for(let i=1;i<=100;i++){
    await wait(q,"verify-card-"+i);
    let sample;
    for(let poll=0;poll<12;poll++){
      await check();
      sample=await read(q,shop,w);
      if(sample.ambiguous||!sample.shop)throw Error("unverified card identity");
      if(sample.empty)throw Error("unconfirmed empty card view");
      if(sample.period&&(sample.active===i||sample.noPager&&i===1)&&sample.data?.length&&sample.data[0].id!==last)break;
      if(poll===11)throw Error(i===1&&!sample.data?.length?"card view not loaded":"unverified card page");
      await q.waitForTimeout(850);
    }
    const page=parseCardPage(sample,i);
    if(i>1&&pages[0].total!==page.total)throw Error("changed card total");
    for(const row of page.rows){
      if(seen.has(row.id))throw Error("duplicate card listing");
      seen.add(row.id);
    }
    last=page.rows[0].id;
    pages.push(page);
    if(io.onBatch){
      await check();
      await io.onBatch(page.rows);
      await check();
    }
    if(page.visibleOnly||seen.size===page.total){
      await check();
      return cardReport(pages,catalog,at);
    }
    if(seen.size>page.total)throw Error("card overflow");
    await wait(q,"next-card-"+i);
    await check();
    const current=await read(q,shop,w);
    if(!current.shop||!current.period||current.active!==i||current.total!==page.total||
      current.data?.[0]?.id!==last)throw Error("changed card view");
    signal.throwIfAborted();
    await (io.next??nextPage)(q,i);
  }
  throw Error("card page limit");
}

export async function openCard(q,shop,catalog,signal,guard,allowRevisit=true,onBatch){
  if(!onCard(q)){
    await waitForAnalysis(q,"open-card-report");
    await safe(q,shop,signal,guard);
    const entry=cardMenu(q);
    if(await entry.count()!==1)throw Error("ambiguous card menu");
    await entry.click({timeout:6000});
    await q.waitForURL(u=>u.origin===origin&&u.pathname===route,{waitUntil:"domcontentloaded",timeout:16000});
  }
  try{return await readCard(q,shop,catalog,signal,guard,{onBatch})}
  catch(error){
    if(!allowRevisit||!canRevisit(error))throw error;
    await revisitCompass(q,shop,signal,guard);
    return openCard(q,shop,catalog,signal,guard,false,onBatch);
  }
}
