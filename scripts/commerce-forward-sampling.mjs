// Evidence for the forward test is derived from the frozen split and the
// original, sealed observations. Reports contain aggregate counts only.
import fs from "node:fs";
import path from "node:path";
import {day,chinaDay} from "../dist/src/autolist/shop-study-rules.js";
import {nameBand} from "../dist/src/autolist/shop-study-benefit.js";
import {fullReadout} from "./commerce-training-rules.mjs";
import {independent,productText,selectFresh,listingKeys} from "./commerce-forward-rules.mjs";

// Include catalog entries not yet visited by OCR. A later refresh may change
// the catalog timestamp or cover, but cannot make their ID or name new.
export function seenCatalog(root,at,read,write){
  const key="training/forward/catalog/"+at+".json";
  const prior=read(key);
  if(prior){
    if(prior.at!==at||!Array.isArray(prior.seen)||!prior.seen.every(id=>/^[a-f0-9]{64}$/.test(id)))
      throw Error("Invalid catalog boundary");
    return prior.seen;
  }
  const dir=path.join(root,"catalog"),cutoff=chinaDay(at),ids=new Set();
  for(const date of fs.readdirSync(dir).filter(d=>/^\d{4}-\d\d-\d\d$/.test(d)&&d<=cutoff)){
    for(const name of fs.readdirSync(path.join(dir,date)).filter(n=>/^\d\d\.json$/.test(n))){
      const catalog=read("catalog/"+date+"/"+name);
      if(!catalog||!Number.isSafeInteger(catalog.at)||chinaDay(catalog.at)!==date||catalog.code+".json"!==name)
        throw Error("Unverified catalog boundary");
      if(catalog.at>at)continue;
      for(const row of catalog.rows)for(const id of listingKeys(row))ids.add(id);
    }
  }
  const seen=[...ids].sort();
  write(key,{at,seen});
  return seen;
}

const locator=r=>[r.code,r.id,r.image].join("/");
export function bindObservations(full,snapshots,read){
  const byLink=new Map(),images=new Map();
  const parts=new Map(full.train.map(r=>[r.image,"training"]));
  for(const r of full.holdout)parts.set(r.image,"holdout");
  for(const r of snapshots){
    if(!/^[a-f0-9]{64}$/.test(r.image))continue;
    if(!images.has(r.image)){
      const vision=read("vision/"+r.image+".json");
      const at=vision?.image===r.image&&Number.isSafeInteger(vision.at)?vision.at:null;
      images.set(r.image,{at,part:parts.get(r.image)});
    }
    byLink.set(locator(r),r.at);
  }
  const rows=full.holdout.map(r=>({...r,at:byLink.get(locator(r))??null,visionAt:images.get(r.image)?.at??null}));
  return {rows,images:[...images.values()]};
}

function coverage(rows){
  const size=independent(rows);
  const missing=(n,min)=>Math.max(0,min-n);
  const segments=Object.fromEntries(Object.entries(size.segments).map(([channel,v])=>
    [channel,{n:missing(v.n,3),shops:missing(v.shops,2)}]));
  return {...size,deficit:{rows:missing(size.rows,24),groups:missing(size.groups,10),shops:missing(size.shops,3),segments}};
}

export function sampleWindow(trial,cohort,now,frozen){
  const flow={};
  const rows=frozen?.rows??selectFresh(trial,cohort.rows,cohort.registry,now,flow);
  const size=coverage(rows);
  if(trial.readout===fullReadout){
    size.byName={};
    for(const band of ["short","long"])
      size.byName[band]=coverage(rows.filter(r=>nameBand(productText(r,trial))===band));
    // A mixed population alone cannot authorize either production input.
    // Never lock or score a batch that is guaranteed to fail on sample size.
    size.ready&&=Object.values(size.byName).some(v=>v.ready);
  }
  if(frozen)return {rows,size:{...size,locked:true}};
  if(cohort.images){
    const fresh=cohort.images.filter(i=>i.at>trial.at&&i.at<=now);
    const training=fresh.filter(i=>i.part==="training").length;
    const holdout=fresh.filter(i=>i.part==="holdout").length;
    flow.observed={fresh:fresh.length,training,holdout,other:fresh.length-training-holdout};
  }
  return {rows,size:{...size,flow}};
}

const stamp=at=>new Date(at).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false});
function describe(label,s){
  const d=s.deficit;
  const channels=Object.entries({sold:"成交",organic:"自然",search:"搜索"}).map(([key,name])=>{
    const r=d.segments[key];
    return name+"缺 "+r.n+" 张、"+r.shops+" 店";
  });
  return label+"已有 "+s.rows+" 张、"+s.groups+" 商品组、"+s.shops+" 店。"+
    (s.ready?"数量达标。":"还缺 "+d.rows+" 张、"+d.groups+" 组、"+d.shops+" 店。"+channels.join("，")+"。");
}
export function forwardLines(status,queue){
  const lines=[],s=status?.size,f=s?.flow;
  if(status?.narrower)lines.push("候选未覆盖原版已获准的字段和名称范围，未替换现有版本。","");
  if(queue?.items?.length)lines.push("已登记等待复验的候选 "+queue.items.length+" 个。按老师有效回执时间依次处理，轮到时再冻结，不能补算排队期间的旧图。","");
  if(!s?.deficit||status.reason!=="waiting")return lines;
  lines.push("跨店复验冻结于 "+stamp(status.at)+"，有效期至 "+stamp(status.at+14*day)+"。","");
  if(f?.observed){
    const v=f.observed;
    lines.push("冻结后首次读到的原图 "+v.fresh+" 张。其中训练侧 "+v.training+" 张，留出侧 "+v.holdout+
      " 张，未形成合格样本 "+v.other+" 张。读图时间和商品快照时间都必须晚于冻结。","");
  }
  if(f)lines.push("共核对留出图 "+f.input+" 张。依次排除旧商品快照 "+f.oldCatalog+" 张、旧原图 "+f.oldImage+
    " 张、时间或凭证异常 "+(f.invalidClock+f.invalid)+" 张、与训练冲突 "+f.training+" 张、冻结时已见 "+f.known+
    " 张、批内重复 "+f.duplicate+" 张、超出单批上限 "+f.overflow+" 张。最终保留 "+s.rows+" 张。","");
  lines.push(describe("全体",s),"");
  if(s.byName)lines.push(describe("短名称",s.byName.short),describe("长名称",s.byName.long),
    "全体和至少一类名称均须达标才动用复验。各缺口可重叠，数量达标仍需通过效果检验。","");
  return lines;
}
