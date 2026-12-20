import {evidenceGroups,sizes,summarize,family,applySpecialist,day,type Example,type Index,type Profile} from "./shop-study-rules.js";

export const policy="held-out-shops-v1";
export const modelPolicy="forward-teacher-v1";
export const nameBand=(name:string)=>Array.from(name.normalize("NFKC").trim()).length<=16?"short":"long";
export const features=["style","layout","cue","setting","headline","subtitle","points"] as const;
type Feature=typeof features[number];

// Count each independent unit once. Equal outcomes abstain. The threshold is a conservative
// internal decision rule, not a guarantee that future orders or conversion will increase.
export function pairedEvidence(deltas:number[],tests=features.length as number){
  if(!Number.isInteger(tests)||tests<1||!deltas.every(Number.isFinite))throw Error("Invalid comparison");
  const wins=deltas.filter(x=>x>0).length,losses=deltas.filter(x=>x<0).length;
  const n=wins+losses;
  let term=2**(-n),tail=term;
  for(let i=1;i<=losses;i++){
    term*= (n-i+1)/i;
    tail+=term;
  }
  const adjusted=Math.min(1,tail*tests);
  return {wins,losses,ties:deltas.length-n,adjusted,passed:wins>losses&&adjusted<=0.05};
}

function matches(row:Example,profile:Profile,key:Feature){
  const v=profile[key];
  if(typeof v==="number")return v>0&&Math.abs(sizes(row.study)[key as "headline"|"subtitle"|"points"]-v)<=1;
  return v!=="其他"&&v===row.study[key as "style"|"layout"|"cue"|"setting"];
}
// Unapproved fields remain neutral, including fields of an otherwise validated shop profile.
export function scopedProfile(index:Index,name:string,picks:Record<string,unknown>,now:number){
  const label=family(name);
  if(index.policy!==policy||!label||index.updated>now||now-index.updated>14*day)return;
  const existing=index.profiles[label];
  if(!existing||existing.count<16||existing.shops<3||!existing.validUntil||existing.validUntil<now)return;
  const after=applySpecialist(index,name,picks)?.profiles[label];
  if(!after)return;
  const profile:Profile={...existing,style:"其他",layout:"其他",cue:"其他",setting:"其他",headline:0,subtitle:0,points:0};
  let applied=false;
  for(const k of features){
    if(!picks[k]||picks[k]!==after[k]||picks[k]==="其他"||picks[k]==="复杂拼贴")continue;
    Object.assign(profile,{[k]:after[k]});
    applied=true;
  }
  return applied?{...index,profiles:{[label]:profile}}:undefined;
}
function signal(row:Example,channel:"organic"|"search"){
  const s=row.signals;
  return (s.naturalSearchOrders??0)>0||(channel==="organic"?(s.naturalOrders??0)>0:(s.searchOrders??0)>0);
}
export function verifiedProfiles(rows:Example[],now:number,previous?:Index){
  const groups=evidenceGroups(rows,now);
  const index:Index={schema:1,updated:now,profiles:{},policy};
  const checks:Record<string,unknown>={};
  const all=[...groups.values()].flat();
  for(const [name,list] of groups){
    const candidate=summarize(list);
    if(!candidate)continue;
    const details:Record<string,unknown>={};
    const codes=[...new Set(list.map(r=>r.code))];
    const folds=codes.map(code=>({
      test:list.filter(r=>r.code===code),
      fit:summarize(list.filter(r=>r.code!==code)),
      generic:summarize(all.filter(r=>r.code!==code))
    }));
    const accepted:Feature[]=[];
    checks[name]={count:list.length,shops:codes.length,accepted,details};
    if(list.length<16||codes.length<3||folds.some(x=>!x.fit||!x.generic))continue;
    const prior=previous?.policy===policy?previous.profiles[name]:undefined;
    const result:Profile={...candidate,style:"其他",layout:"其他",cue:"其他",setting:"其他",headline:0,subtitle:0,points:0};
    for(const k of features){
      if(!candidate[k]||candidate[k]==="其他"||!folds.every(f=>f.fit![k]===candidate[k]))continue;
      const score=(row:Example,p:Profile)=>Number(matches(row,p,k));
      const diff=(row:Example,other:Profile)=>score(row,candidate)-score(row,other);
      const deltas=folds.map(f=>f.test.reduce((n,r)=>n+diff(r,f.generic!),0));
      const control=pairedEvidence(deltas,features.length*groups.size);
      const accuracy=list.reduce((n,r)=>n+score(r,candidate),0)/list.length;
      const segments=(["organic","search"] as const).map(channel=>{
        const subset=folds.flatMap(f=>f.test.filter(r=>signal(r,channel)).map(r=>({r,ref:f.generic!})));
        return {channel,n:subset.length,shops:new Set(subset.map(x=>x.r.code)).size,
          gain:subset.reduce((n,x)=>n+diff(x.r,x.ref),0),previous:prior?subset.reduce((n,x)=>n+diff(x.r,prior),0):0};
      });
      const unchanged=!prior||prior[k]===candidate[k]||prior[k]==="其他"||!prior[k];
      const improves=unchanged||pairedEvidence(folds.map(f=>f.test.reduce((n,r)=>n+diff(r,prior!),0)),
        features.length*groups.size).passed;
      details[k]={control,accuracy,segments,improves};
      if(!control.passed||deltas.some(n=>n<0)||accuracy<0.7||!improves||
        segments.some(x=>x.n<3||x.shops<2||x.gain<0||x.previous<0))continue;
      accepted.push(k);
      Object.assign(result,{[k]:candidate[k]});
    }
    if(accepted.length)index.profiles[name]=result;
  }
  return {index,checks};
}
