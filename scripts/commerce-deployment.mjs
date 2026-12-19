import {fields,swappedProducts} from "./commerce-training-rules.mjs";
import {day} from "../dist/src/autolist/shop-study-rules.js";

export const currentUse=(use,now=Date.now())=>!!use?.key&&use.at<=now&&now-use.at<=14*day&&
  Array.isArray(use.allowed)&&use.allowed.length>0;
const off=(reason,checked=0)=>({key:null,allowed:[],reason,checked});

// A rejected challenger never inherits production eligibility. Re-evaluate the incumbent
// on later evidence, excluding the images used to select it in the first place.
export function reviewDeployment(previous,candidate,origin,data,report,now=Date.now()){
  if(candidate.checks.qualified){
    return {key:candidate.key,adapter:candidate.adapter,allowed:candidate.checks.allowed,at:now,
      reason:"qualified",checked:data.holdout.length,seen:data.holdout.map(r=>r.image)};
  }
  if(!previous?.key)return off("no-eligible-version");
  if(!currentUse(previous,now))return off("expired");
  if(!origin||report.reference?.length!==data.holdout.length)throw Error("Missing incumbent comparison");
  const seen=new Set([...(previous.seen??[]),...origin.holdout.map(row=>row.image)]);
  const fresh=data.holdout.map((r,i)=>({r,i})).filter(item=>!seen.has(item.r.image));
  if(fresh.length<20||new Set(fresh.map(item=>item.r.group)).size<3)return previous;
  const results={};
  const swapped=swappedProducts(fresh.map(x=>x.r),fresh.map(x=>report.reference[x.i]));
  for(const key of previous.allowed){
    const idx=Object.keys(fields).indexOf(key);
    if(idx<0)throw Error("Unknown active field");
    const counts=fields[key].map((_,v)=>data.train.filter(row=>row.y[idx]===v).length);
    const majority=counts.indexOf(Math.max(...counts));
    const score=pick=>fresh.filter(({r,i})=>r.y[idx]===pick(i)).length/fresh.length;
    results[key]={current:score(i=>report.reference[i][idx]),base:score(i=>report.baseline[i][idx]),
      majority:score(()=>majority),swapped:swapped.per[key],distinct:new Set(fresh.map(({i})=>report.reference[i][idx])).size};
  }
  const allowed=previous.allowed.filter(k=>{
    const a=results[k];
    return a.current>=0.65&&a.current>Math.max(a.majority,a.base,a.swapped+1e-9)&&a.distinct>1;
  });
  if(!allowed.length)return {...off("regression",fresh.length),results};
  return {...previous,reason:"rechecked",allowed,at:now,checked:fresh.length,results,
    seen:[...seen,...fresh.map(x=>x.r.image)]};
}
