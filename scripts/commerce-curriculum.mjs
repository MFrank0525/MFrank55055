import {day} from "../dist/src/autolist/shop-study-rules.js";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {reviewVersion} from "./shop-study-quality.mjs";
import {sampleId,shortTitle,readoutVersion,objectiveVersion} from "./commerce-training-rules.mjs";

// Legacy covers remain available as structural evidence. Expired orders no longer add weight.
export function expirePerformance(row,now){
  if(Number.isSafeInteger(row.at)&&row.at<=now&&now-row.at<=14*day)return row;
  return {...row,fresh:false,signals:{}};
}
// Keep the archived structure of earlier links. A fresh Compass snapshot supersedes old order evidence.
export function refreshEvidence(prior,observed,stores){
  const refreshed=new Map(stores.filter(s=>s.compass!==null).map(s=>[s.code,s.at]));
  const latest=new Map();
  for(const r of prior){
    const stale=refreshed.has(r.code)&&r.at<refreshed.get(r.code);
    latest.set(r.code+"/"+r.id,stale?{...r,signals:{},fresh:false}:r);
  }
  for(const row of observed)latest.set(row.code+"/"+row.id,row);
  return [...latest.values()];
}
const splits=["train","holdout"];
const identifiers=r=>["image:"+r.image,"id:"+r.id,"product:"+r.product,"group:"+r.group];
export function partitionHistory(history){
  const used=new Map(),shorts=new Map();
  const conflicts=(side,row)=>identifiers(row).some(k=>used.has(k)&&used.get(k)!==side)||
    shorts.get(shortTitle(row.product))?.has(side==="train"?"holdout":"train")===true;
  for(const dataset of history)for(const side of splits)for(const row of dataset[side]){
    if(identifiers(row).some(k=>used.has(k)&&used.get(k)!==side))throw Error("Prior train/test overlap detected");
    const title=shortTitle(row.product);
    if(!shorts.has(title))shorts.set(title,new Set());
    shorts.get(title).add(side);
    for(const k of identifiers(row))used.set(k,side);
  }
  return {conflicts};
}

function select(rows,max,seed,old){
  if(rows.length<=max)return rows;
  const chosen=new Map();
  // Give scarce recent orders first choice. Round robin over product groups within each stratum.
  const order=rows.map(r=>({r,rank:digest(seed+r.image),fresh:!old.has(sampleId(r))}))
    .sort((a,b)=>a.rank.localeCompare(b.rank));
  function take(list,limit){
    const groups=new Map();
    for(const {r} of list){
      if(!groups.has(r.group))groups.set(r.group,[]);
      groups.get(r.group).push(r);
    }
    for(let i=0;groups.size&&chosen.size<limit;i++){
      for(const [group,items] of groups){
        if(!items[i])groups.delete(group);
        else chosen.set(items[i].image,items[i]);
        if(chosen.size===limit)break;
      }
    }
  }
  const reserve=Math.floor(max/2);
  take(order.filter(x=>x.r.weight>1),reserve);
  take(order.filter(x=>x.fresh),Math.min(max,chosen.size+Math.floor(max*0.45)));
  take(order,max);
  return [...chosen.values()].sort((a,b)=>a.image.localeCompare(b.image));
}

export function planTraining(full,prior,registry=partitionHistory(prior?[prior]:[])){
  const data={...full,review:reviewVersion,method:"product-contrast-v3",objective:objectiveVersion,readout:readoutVersion,population:{},excluded:0,added:0};
  const reserved=new Set();
  for(const side of splits){
    const rows=full[side].filter(r=>!registry.conflicts(side,r)&&!reserved.has(shortTitle(r.product)));
    if(side==="train")for(const r of rows)reserved.add(shortTitle(r.product));
    const old=new Set(prior?.population?.[side]??prior?.[side]?.map(sampleId)??[]);
    data.population[side]=rows.map(sampleId);
    data.excluded+=full[side].length-rows.length;
    if(side==="train")data.added=data.population.train.filter(id=>!old.has(id)).length;
    const selected=select(rows,side==="train"?448:160,full.key,old);
    data[side]=selected;
    data[side+"Groups"]=new Set(selected.map(r=>r.group)).size;
  }
  data.key=digest(JSON.stringify([data.review,data.method,data.readout,data.objective,full.key,data.train,data.holdout,data.population]));
  return data;
}

export function cohorts(data,r){
  function score(filter){
    const rows=data.holdout.map((item,i)=>({item,i})).filter(({item})=>filter(item));
    const shops=new Set(rows.map(({item})=>item.code)).size;
    if(!rows.length)return {count:0,shops};
    const mean=answers=>rows.reduce((acc,{item,i})=>
      acc+item.y.filter((n,k)=>n===answers[i][k]).length/item.y.length,0)/rows.length;
    const majority=data.train[0].y.map((_,i)=>{
      const counts=data.fields[Object.keys(data.fields)[i]].map((_,n)=>data.train.filter(row=>row.y[i]===n).length);
      return counts.indexOf(Math.max(...counts));
    });
    return {count:rows.length,shops,after:mean(r.predictions),before:mean(r.baseline),
      majority:mean(data.holdout.map(()=>majority))};
  }
  return {sold:score(x=>x.weight>1),organic:score(x=>x.organic),search:score(x=>x.search)};
}
