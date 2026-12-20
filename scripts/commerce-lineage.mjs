// The training ancestor can be an isolated checkpoint. Only a live certificate
// identifies an incumbent for deployment, expiry and subsequent comparisons.
import {digest} from "../dist/src/autolist/scene-learning.js";
import {fields} from "./commerce-training-rules.mjs";
const hash=x=>digest(JSON.stringify(x));
const valid=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const compatible=(s,d)=>["base","schema","review","method","readout","objective","fold"].every(k=>s[k]===d[k]);
export const continuation="verified-v1";
export function productionOrigin(run){
  if(!run.continuation)return run.parent??null;
  if(run.continuation!==continuation||run.incumbent!==null&&(!valid(run.incumbent)||run.incumbent!==run.parent))
    throw Error("Invalid production comparison");
  return run.incumbent;
}

// A tie against an independently verified label is useful for a research
// start. It never counts as a win in screened() or grants production scope.
export function eligibleFields(s,teacher){
  const c=s?.checks,v=teacher?.result;
  if(s?.status!=="qualified"||s.active!==s.key||!c?.qualified||!Array.isArray(c.allowed)||
    !(c.after?.mean>c.control?.mean)||!v||v.key!==s.key||v.adapter!==s.adapter||
    !Number.isSafeInteger(teacher.at)||teacher.at<s.finished||!(v.samples>=4)||
    s.parentFields?.some(k=>!(c.after.per[k]>=c.reference?.per?.[k]))||
    [s.correction,s.priorCorrections].some(x=>x&&x.count!==x.correct))return [];
  return c.allowed.filter(k=>{
    const a=v.scores?.[k];
    return fields[k]&&c.after.per[k]>c.control.per[k]&&a?.consistent===true&&a.losses===0&&a.rejected===0&&
      a.wins+a.equal>=Math.ceil(v.samples*2/3);
  });
}

export function selectOrigin(data,history,live,inspect){
  const origin={continuation,parent:null,incumbent:live?.key??null};
  for(const s of history.slice().reverse()){
    if(live&&s.key!==live.key||s.status!=="qualified"||!s.checks?.qualified||!compatible(s,data))continue;
    const checked=inspect(s);
    if(!checked)continue;
    const {run,teacher}=checked;
    if(![s.key,s.final,s.adapter].every(valid)||run.key!==s.key||run.adapter!==s.adapter||run.final!==s.final||
        live&&live.adapter!==s.adapter)throw Error("Wrong training ancestor");
    const supported=live?live.allowed:eligibleFields(run,teacher);
    if(!supported?.length)continue;
    return {...origin,parent:s.key,parentFinal:s.final,parentAdapter:s.adapter,
      parentFields:supported,parentTeacher:hash(teacher)};
  }
  if(live)throw Error("Unavailable production ancestor");
  return origin;
}

export const rehearsalVersion="verified-recall-v1";
// New plans reserve space for verified corrections first. Legacy plans must
// keep the original ordering for checkpoint recovery and historical audits.
export function increment(rows,prior,recall=[],rehearsal){
  const identity=r=>hash([r.product,r.qualityKey,r.y,r.weight]);
  const known=new Map(prior.map(r=>[r.image,identity(r)]));
  if(known.size!==prior.length||new Set(rows.map(r=>r.image)).size!==rows.length||
    rows.some(r=>!valid(r.image)))throw Error("Ambiguous update sample");
  const selected=new Set(rows.filter(r=>r.teacherFocus?.length||r.revisit?.length||
    known.get(r.image)!==identity(r)).map(r=>r.image));
  const seed=hash([...selected].sort()),groups=new Map();
  const limit=Math.min(rows.length,selected.size+Math.min(64,Math.max(32,Math.ceil(selected.size/2))));
  const history=new Set(recall.map(([image])=>image));
  if(rehearsal!==undefined){
    if(rehearsal!==rehearsalVersion)throw Error("Unknown rehearsal version");
    const train=new Map(rows.map(r=>[r.image,r])),seen=new Set();
    for(const item of recall){
      const [image,i]=item,id=image+"/"+i;
      if(!Array.isArray(item)||item.length!==2||!Number.isInteger(i)||i<0||
        !Number.isInteger(train.get(image)?.y?.[i])||seen.has(id))throw Error("Invalid correction");
      seen.add(id);
      selected.add(image);
    }
  }
  const rest=rows.filter(r=>!selected.has(r.image)).map(r=>({r,rank:digest(seed+r.image)}))
    .sort((a,b)=>Number(history.has(b.r.image))-Number(history.has(a.r.image))||
      b.r.weight-a.r.weight||a.rank.localeCompare(b.rank));
  for(const {r} of rest){
    if(!groups.has(r.group))groups.set(r.group,[]);
    groups.get(r.group).push(r.image);
  }
  for(let i=0;groups.size&&selected.size<limit;i++)for(const [group,items] of groups){
    if(!items[i])groups.delete(group);
    else selected.add(items[i]);
    if(selected.size===limit)break;
  }
  return rows.filter(r=>selected.has(r.image)).map(r=>r.image);
}

export function planReceipt(data,settings,previous){
  return {key:data.key,previous:previous??null,dataset:hash(data),settings:hash(settings)};
}
export function verifyPlan(proof,data,settings,previous){
  if(!proof||!valid(proof.key)||hash(planReceipt(data,settings,previous))!==hash(proof))
    throw Error("Changed training plan");
  return true;
}

export function verifyLineage(data,settings,report,seed,prior){
  productionOrigin(settings);
  if(report.key!==data.key||report.parent!==settings.parent||settings.continuation!==continuation)
    throw Error("Unexpected training origin");
  if(settings.rehearsal!==undefined&&(!settings.parentHead||!Array.isArray(settings.recall)))
    throw Error("Invalid rehearsal plan");
  if(!settings.parent){
    if(settings.parent!==null||settings.updateImages||report.updateImages||report.reference||
       settings.parentFinal||settings.parentAdapter||settings.parentTeacher||settings.parentHead)throw Error("Unexpected cold start");
    return true;
  }
  if(!seed||!prior||!compatible(seed,data)||!compatible(prior,data)||!valid(seed.key)||seed.key===data.key||
    seed.key!==settings.parent||seed.key!==prior.key||seed.status!=="qualified"||!seed.checks?.qualified||
    !valid(settings.parentTeacher)||seed.adapter!==settings.parentAdapter||seed.final!==settings.parentFinal||
    seed.final!==report.initial||hash(data.fields)!==hash(prior.fields)||
    report.reference?.length!==data.holdout.length)throw Error("Unverified parent weights");
  if(settings.parentHead!==undefined&&(!valid(settings.parentHead)||seed.head!==settings.parentHead||
    report.head?.sha!==settings.parentHead||report.head?.inherited!==seed.key||
    hash(report.head.predictions)!==hash(report.reference)))throw Error("Classifier differs from ancestor");
  const images=increment(data.train,prior.train,settings.parentHead?settings.recall:[],settings.rehearsal);
  if(!images.length||report.examples!==images.length||hash(images)!==hash(settings.updateImages)||
    hash(images)!==hash(report.updateImages))throw Error("Wrong gradient samples");
  return true;
}
