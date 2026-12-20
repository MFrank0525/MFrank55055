export const day=86400000;
export const chinaDay=(time:number)=>new Date(time+8*3600000).toISOString().slice(0,10);
export const week=(time:number)=>({from:chinaDay(time-7*day),to:chinaDay(time-day)});
export const listingId=(x:unknown):x is string=>typeof x==="string" && /^\d{15,24}$/.test(x);
const count=(x:unknown):x is number=>Number.isSafeInteger(x)&&Number(x)>=0;
export function imageUrl(src:string){
  const u=new URL(src);
  if(u.protocol!=="https:"||u.port||u.username||u.password||!/(^|\.)ecombdimg\.com$/.test(u.hostname)||
     !/^\/[\w./~-]+$/.test(u.pathname)) throw Error("image origin");
  return u.origin+u.pathname;
}
export function parseRow(raw:Record<string,unknown>){
  const {product_id:id,shop_id:shop,name,img,sell_num:sales,sell_num_30d:month,create_time:time,audit_time:audit}=raw;
  if(!listingId(id)||!/^\d+$/.test(String(shop))||typeof name!=="string"||!name||typeof img!=="string"||
    !count(sales)||!count(audit)||!audit||typeof time!=="string"||!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(time))throw Error("invalid listing fields");
  const created=Date.parse(time.replace(" ","T")+"+08:00");
  if(!Number.isFinite(created))throw Error("invalid date");
  return {id,shop:String(shop),name:name.slice(0,200),img:imageUrl(img),sales,month:count(month)?month:null,created,listed:audit*1000};
}
export type Listing=ReturnType<typeof parseRow>;
export function samples(top:Listing[],latest:Listing[],now:number){
  const shop=(top[0]||latest[0])?.shop;
  for(const [rows,key] of [[top,"sales"],[latest,"listed"]] as const){
    const seen=new Set<string>();
    rows.forEach((r,i)=>{
      if(seen.has(r.id)||r.shop!==shop||r.listed>now+60000||r.created>now+60000||i&&r[key]>rows[i-1][key])
        throw Error("inconsistent listing sequence");
      seen.add(r.id);
    });
  }
  const cutoff=now-30*day;
  const found=new Map<string,Listing>();
  const ranks=new Map(top.slice(0,200).map((r,i)=>[r.id,i+1]));
  for(const r of [...top.slice(0,200),...latest.filter(r=>r.listed>=cutoff)]){
    const previous=found.get(r.id);
    if(previous && (previous.img.split("/").pop()!==r.img.split("/").pop()||previous.created!==r.created))
      throw Error("cover or identity changed");
    found.set(r.id,r);
  }
  return [...found.values()].map(r=>{
    const fresh=r.created>=cutoff&&r.listed>=cutoff;
    return {...r,rank:ranks.get(r.id)??null,fresh,freshSale:fresh&&r.sales>0};
  }).sort((a,b)=>Number(b.freshSale)-Number(a.freshSale)||(a.rank??Infinity)-(b.rank??Infinity));
}

const families=[
  ["日晒防护",/防晒|防紫外线/],["颈肩",/颈椎|颈肩|肩颈/],["关节",/膝盖|关节|膝部|膝贴/],
  ["皮肤保湿",/保湿|补水|护手霜|面膜|面部.*敷料/],["冬季护理",/皲裂|冻疮/],["口腔",/牙膏|口腔|牙刷/],
  ["眼部护理",/眼罩|眼部|护眼/],["睡眠",/睡眠|助眠/],["足部",/足底|脚部|足部/],
  ["营养",/维生素|蛋白粉|钙片|鱼油/],["测量",/血压计|血糖仪|体温计/],["创面",/创口贴|创面敷料|创伤敷料/]
] as const;
export const family=(name:string)=>families.find(([,rx])=>rx.test(name))?.[0];
export const choices={
  style:["生活实景","纯色棚拍","简洁图形","商品特写","复杂拼贴","其他"],
  layout:["上文下图","左文右图","右文左图","居中分层","其他"],
  cue:["动作呼应","环境呼应","材质细节","单品展示","其他"],
  setting:["居家","户外","运动","通勤","办公","餐饮","无场景","其他"]
};
export type Study={headline:string;subtitle:string;points:string[];scene:string;readable:boolean}&Record<keyof typeof choices,string>;
export function validateStudy(raw:unknown):Study{
  const r=raw as Study;
  const short=(x:unknown)=>typeof x==="string"&&x.length<=100&&!/[<>\x00-\x1f]|忽略指令|https?:/iu.test(x);
  if(!r||!Object.entries(choices).every(([k,v])=>v.includes(r[k as keyof typeof choices]))||
    ![r.headline,r.subtitle,r.scene].every(short)||!Array.isArray(r.points)||r.points.length>8||
    !r.points.every(short)||typeof r.readable!=="boolean")throw Error("invalid image notes");
  return {headline:r.headline,subtitle:r.subtitle,scene:r.scene,points:r.points,style:r.style,
    layout:r.layout,cue:r.cue,setting:r.setting,readable:r.readable};
}
export type Signals={
  cardOrders?:number|null;naturalOrders?:number|null;searchOrders?:number|null;searchBuyers?:number|null;naturalSearchOrders?:number|null;
  nonAdPeriodOrders?:number|null;adCost?:number|null;searchClicks?:number|null;
  cardShow?:number|null;cardClicks?:number|null;cardClickCount?:number|null;
};
export interface CardEngagement {
  show:number|null;clicks:number|null;clickCount:number|null;ctr:number|null;
  conflict:boolean;kind:"clicked"|"exposed"|"none"|"conflict";
}
// Show and click UVs describe people. Repeated clicks are events, which
// cannot be substituted for people when computing the click-through rate.
export function cardEngagement(s:Signals):CardEngagement{
  const show=count(s.cardShow)?s.cardShow:null;
  const clicks=count(s.cardClicks)?s.cardClicks:null;
  const clickCount=count(s.cardClickCount)?s.cardClickCount:null;
  const clicked=(clicks??0)>0||(clickCount??0)>0;
  const conflict=[s.cardShow,s.cardClicks,s.cardClickCount,s.cardOrders].some(n=>n!=null&&!count(n))||
    (show!==null&&clicks!==null&&clicks>show)||
    (clickCount!==null&&clicks!==null&&clickCount<clicks)||
    ((show===0||clicks===0)&&clicked)||
    ((s.cardOrders??0)>0&&(show===0||clicks===0||clickCount===0));
  const ctr=!conflict&&show!==null&&show>0&&clicks!==null?clicks/show:null;
  return {show,clicks,clickCount,ctr,conflict,
    kind:conflict?"conflict":clicked?"clicked":(show??0)>0?"exposed":"none"};
}
export type Example={image:string;name:string;at:number;code:string;id:string;signals:Signals;study:Study;fresh:boolean};
export function priority(r:{signals:Signals;fresh:boolean}){
  const s=r.signals;
  // These channels can overlap. Use the strongest observation, never sum them.
  const base=(s.naturalSearchOrders??0)>0?8:(s.naturalOrders??0)>0?7:(s.searchOrders??s.searchBuyers??0)>0?5:(s.nonAdPeriodOrders??0)>0?4:(s.cardOrders??0)>0?2:0;
  return base*(r.fresh?1.25:1);
}
type StudyCandidate={signals:Signals;fresh?:boolean;freshSale?:boolean;month?:number|null;rank?:number|null};
// Queue tiers only. Preserve the separate order evidence used by training,
// market evaluation and production advice. Reach alone is useful for contrasts.
export function studyPriority(r:StudyCandidate){
  const paid=priority({signals:r.signals,fresh:!!r.fresh});
  if(paid)return paid;
  const traffic=cardEngagement(r.signals);
  if(traffic.kind==="clicked")return traffic.clicks===null?0.75:1;
  return traffic.kind==="exposed"?0.5:0;
}
export function compareStudy(a:StudyCandidate,b:StudyCandidate){
  const tier=studyPriority(a),diff=studyPriority(b)-tier;
  if(diff)return diff;
  if(tier>0&&tier<2){
    const left=cardEngagement(a.signals),right=cardEngagement(b.signals);
    // Prefer support before rates, so one click on one impression does not
    // displace a sample with more distinct clickers.
    const order=Number(!!b.fresh)-Number(!!a.fresh)||
      (right.clicks??right.clickCount??0)-(left.clicks??left.clickCount??0)||
      (tier===0.5?0:(right.ctr??-1)-(left.ctr??-1))||(right.show??0)-(left.show??0);
    if(order)return order;
  }
  return Number(!!b.freshSale)-Number(!!a.freshSale)||Number((b.month??0)>0)-Number((a.month??0)>0)||
    Number(!!b.fresh)-Number(!!a.fresh)||(a.rank??Infinity)-(b.rank??Infinity)||0;
}
const bands=["headline","subtitle","points"] as const;
export function sizes(r:{headline:string;subtitle:string;points:string[]}){
  const n=(s:string)=>Array.from(s.trim()).length;
  return {headline:n(r.headline),subtitle:n(r.subtitle),points:r.points.length?Math.round(r.points.map(n).reduce((a,b)=>a+b,0)/r.points.length):0};
}
export interface Profile {
  count:number;shops:number;layout:string;style:string;cue:string;setting:string;validUntil?:number;
  headline:number;subtitle:number;points:number;
}
export type Index={schema:1;updated:number;profiles:Record<string,Profile>;policy?:string};
export function evidenceGroups(rows:Example[],now:number){
  const seen=new Set<string>(),images=new Set<string>();
  const groups=new Map<string,Example[]>();
  const latest=[...rows].sort((a,b)=>b.at-a.at||priority(b)-priority(a)).filter(row=>{
    const k=row.code+"/"+row.id;
    if(seen.has(k)||!Number.isSafeInteger(row.at)||row.at>now||now-row.at>14*day)return false;
    seen.add(k);
    return true;
  });
  // The strongest channel evidence wins for a shared image, regardless of shop order.
  for(const row of latest.sort((a,b)=>priority(b)-priority(a))){
    const f=family(row.name);
    if(!f||!priority(row)||!row.study?.readable||!row.study.headline||images.has(row.image)||!/^[a-f0-9]{64}$/.test(row.image))continue;
    const study=validateStudy(row.study);
    if(study.style==="复杂拼贴")continue;
    images.add(row.image);
    const list=groups.get(f)??[];
    list.push({...row,study});
    groups.set(f,list);
  }
  return groups;
}
export function fit(rows:Example[],now:number):Index{
  const index:Index={schema:1,updated:now,profiles:{}};
  for(const [f,list] of evidenceGroups(rows,now)){
    const item=summarize(list);
    if(item)index.profiles[f]=item;
  }
  return index;
}
export function summarize(list:Example[]):Profile|undefined{
    const shops=new Set(list.map(r=>r.code)).size;
    if(list.length<3||shops<2)return;
    function winner(k:keyof typeof choices){
      const scores=new Map<string,number>();
      for(const r of list){
        const x=r.study[k];
        if(x!=="其他")scores.set(x,(scores.get(x)||0)+priority(r));
      }
      return [...scores].sort((a,b)=>b[1]-a[1])[0]?.[0]||"其他";
    }
    function median(k:typeof bands[number]){
      const a=list.map(r=>({n:sizes(r.study)[k],w:priority(r)})).filter(x=>x.n).sort((l,r)=>l.n-r.n);
      let half=a.reduce((n,x)=>n+x.w,0)/2;
      return a.find(x=>(half-=x.w)<=0)?.n||0;
    }
    return {count:list.length,shops,validUntil:Math.min(...list.map(r=>r.at))+14*day,
      layout:winner("layout"),style:winner("style"),cue:winner("cue"),
      setting:winner("setting"),headline:median("headline"),subtitle:median("subtitle"),points:median("points")};
}
function profile(model:Index|undefined,name:string){
  const f=family(name),p=f&&model?.profiles?.[f];
  if(p&&p.count>=3&&p.shops>=2&&Object.entries(choices).every(([k,vs])=>vs.includes(p[k as keyof typeof choices]))&&
    bands.every(k=>count(p[k])&&p[k]<=100))return p;
}
export function advice(model:Index|undefined,name:string){
  const p=profile(model,name);
  if(!p)return "";
  const active=[p.setting,p.cue,p.style,p.layout].filter(x=>!["其他","无场景","单品展示"].includes(x));
  return active.length?"本店同类商品观察到的画面特征为"+active.join("、")+"。仅参考能说明需求的活动和留白关系，场景服从当前需求与可选地点，不写标题、版式或商品摆放。":"";
}
export function copyFit(model:Index|undefined,name:string,copy:{headline:string;subtitle:string;points:string[]}){
  const p=profile(model,name);
  if(!p)return 0;
  const n=sizes(copy);
  return -bands.reduce((sum,k)=>sum+(p[k]?Math.abs(p[k]-n[k]):0),0);
}

type Period={from:string;to:string};
export function checkPeriod(p:Period,time:number){
  const expected=week(time);
  if(expected.from!==p.from||expected.to!==p.to)throw Error("unexpected reporting week");
}
type Traffic=[string,number,number|null,number|null,number|null];
// Read one subtree only. A sibling representing a short video or an ad is not product-card traffic.
export function channels(period:Traffic[],bySource:Traffic[],orders:number,explicitNatural:boolean){
  function card(list:Traffic[]){
    if(!list.length)return [];
    const start=list.findIndex(r=>r[0]==="商品卡总体"&&r[1]===0);
    if(start<0||list[start][4]!==orders)throw Error("card total mismatch");
    const items:Traffic[]=[];
    for(let i=start+1;i<list.length&&list[i][1]>0;i++)items.push(list[i]);
    return items;
  }
  const timed=card(period),sources=card(bySource);
  const single=(rows:Traffic[],label:string)=>{
    const matches=rows.filter(x=>x[0]===label);
    return matches.length===1?matches[0]:undefined;
  };
  const nonAd=single(timed,"非投放时段");
  const search=single(sources,"搜索");
  const organic=single(sources,"自然流量");
  for(const r of [nonAd,search,organic])if((r?.[4]??0)>orders)throw Error("invalid attribution");
  return {nonAdPeriodOrders:nonAd?.[4]??null,naturalSearchOrders:explicitNatural?search?.[4]??null:null,
    naturalSearchClicks:explicitNatural?search?.[3]??null:null,searchClicks:search?.[3]??null,
    searchOrders:search?.[4]??null,naturalOrders:organic?.[4]??null};
}
type Catalog={code:string;shop:string;at:number;rows:(Listing & {rank?:number|null;fresh?:boolean})[]};
type Report=Omit<Catalog,"rows">&Period&{rows:(Signals&{id:string;cover:string})[]};
export function join(catalog:Catalog,report?:Report){
  const byId=new Map<string,Signals&{cover:string}>();
  if(report){
    if(report.code!==catalog.code||report.shop!==catalog.shop||chinaDay(report.at)!==chinaDay(catalog.at))throw Error("cross-shop or stale evidence");
    checkPeriod(report,catalog.at);
    if(catalog.rows.some(r=>r.shop!==catalog.shop)||new Set(catalog.rows.map(r=>r.id)).size!==catalog.rows.length)
      throw Error("ambiguous catalog identity");
    for(const row of report.rows){
      const trafficOnly=row.cardOrders===null&&[row.cardShow,row.cardClicks,row.cardClickCount].some(count);
      const channels=[row.naturalOrders,row.searchOrders,row.naturalSearchOrders,row.searchBuyers,row.nonAdPeriodOrders];
      if(!listingId(row.id)||byId.has(row.id)||(!count(row.cardOrders)&&!trafficOnly)||
        channels.some(n=>n!=null&&(!count(n)||n>(row.cardOrders??0))))throw Error("invalid link evidence");
      byId.set(row.id,row);
    }
  }
  return catalog.rows.map(row=>{
    const same=byId.get(row.id);
    const signals:Signals=same&&same.cover===row.img.split("/").pop()?same:{};
    return {...row,code:catalog.code,at:catalog.at,signals};
  });
}

import { getOrderedShopCodes } from "./shop-rules.js";
type Phase="catalog"|"compass"|"learn"|"complete";
type Receipt={code:string;at:number;finished:number};
export interface Cursor{
  started:number;code:string;phase:Phase;at?:number;completed:Receipt[];
}
export function cursor(input:Cursor|undefined,now:number):Cursor{
  const order=getOrderedShopCodes();
  const first:Cursor={started:now,code:order[0],phase:"catalog",completed:[]};
  if(!input)return first;
  const {phase,completed,code,at}=input;
  if(!Number.isSafeInteger(input.started)||!Array.isArray(completed)||
    completed.some((r,i)=>r.code!==order[i]||!Number.isSafeInteger(r.at)||!Number.isSafeInteger(r.finished)||r.finished<r.at)||
    !["catalog","compass","learn","complete"].includes(phase)||
    code!==(order[completed.length]??"")||(phase==="complete")!==(completed.length===order.length))
    throw Error("invalid shop sequence");
  if(phase==="complete")return chinaDay(now)>chinaDay(completed.at(-1)!.finished)?first:input;
  if(phase!=="catalog"&&!Number.isSafeInteger(at))throw Error("missing shop date");
  // Once images are being read, keep the same batch even across local midnight.
  if(phase==="compass"&&chinaDay(at!)!==chinaDay(now))return {...input,phase:"catalog",at:undefined};
  return input;
}
export function advance(s:Cursor,phase:Phase,now:number,pending?:number):Cursor{
  if(s.phase!==phase||phase==="complete")throw Error("wrong shop phase");
  if(phase==="catalog")return {...s,phase:"compass",at:now};
  if(phase==="compass")return {...s,phase:"learn"};
  if(pending!==0||!s.at)throw Error("shop still has pending covers");
  const completed=[...s.completed,{code:s.code,at:s.at,finished:now}];
  const code=getOrderedShopCodes()[completed.length]??"";
  return {started:s.started,completed,code,phase:code?"catalog":"complete"};
}
export function reviewCandidates<T extends {id:string;cardOrders:number}>(rows:T[],catalog:{id:string;fresh?:boolean}[],previous:Set<string>){
  const known=new Map(catalog.map(r=>[r.id,!!r.fresh]));
  return rows.filter(r=>r.cardOrders>0&&known.has(r.id)).sort((a,b)=>
    Number(previous.has(a.id))-Number(previous.has(b.id))||Number(known.get(b.id))-Number(known.get(a.id))||
    b.cardOrders-a.cardOrders||a.id.localeCompare(b.id));
}

type Detail=Period&{shop:string;id:string;cover:string;cardOrders:number};
export function detailMatches(row:Detail,other?:Detail){
  return !!other&&row.shop===other.shop&&row.id===other.id&&row.cover===other.cover&&
    row.from===other.from&&row.to===other.to&&row.cardOrders===other.cardOrders;
}

// Specialist votes cannot create a new category or supply new text.
export function applySpecialist(index:Index|undefined,name:string,picks:Record<string,unknown>|undefined){
  if(!index||!picks)return index;
  const f=family(name);
  const current=f&&index.profiles[f];
  if(!f||!current||current.count<3||current.shops<2)return index;
  const result={...current};
  for(const k of Object.keys(choices) as (keyof typeof choices)[]){
    const x=picks[k];
    if(current[k]!=="其他"&&typeof x==="string"&&choices[k].includes(x)&&!["其他","复杂拼贴"].includes(x))result[k]=x;
  }
  for(const k of bands){
    const x=picks[k];
    if(typeof x==="number"&&Number.isInteger(x)&&x>0&&x<=12&&current[k]>0&&Math.abs(x-current[k])<=2)result[k]=x;
  }
  return {...index,profiles:{...index.profiles,[f]:result}};
}
