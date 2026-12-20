import {classReview} from "./commerce-classes.mjs";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {day} from "../dist/src/autolist/shop-study-rules.js";
import {modelPolicy,pairedEvidence,nameBand} from "../dist/src/autolist/shop-study-benefit.js";
import {fields,shortTitle,fullTitle,fullReadout} from "./commerce-training-rules.mjs";

const hash=x=>digest(JSON.stringify(x));
const keys=Object.keys(fields);
const valid=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
export const productText=(r,trial)=>trial?.readout===fullReadout?fullTitle(r.product??r.name):shortTitle(r.product??r.name);
// Preserve prior trial identities across versions. Product input length must never weaken isolation.
export const listingKeys=r=>[digest("id/"+r.id),digest("name/"+shortTitle(r.product??r.name).replace(/\s/g,""))];
const ids=r=>[digest("image/"+r.image),...listingKeys(r)];
export const identities=rows=>[...new Set(rows.flatMap(ids))].sort();

// A historical authorization without bands applied to both. The challenger
// must retain each actual field/band combination, not just the global list.
export function retainsScope(live,candidate){
  if(!live)return true;
  if(!live.allowed.every(k=>candidate?.allowed?.includes(k)))return false;
  return ["short","long"].every(band=>
    (live.byName?.[band]??live.allowed).every(k=>candidate.byName?.[band]?.includes(k)));
}

export function screened(run,teacher){
  const result=teacher?.result;
  if(!run?.checks?.qualified||run.status!=="qualified"||run.active!==run.key||
    !valid(run.key)||!valid(run.adapter)||result?.key!==run.key||result.adapter!==run.adapter||
    !Array.isArray(result.supported)||!Array.isArray(run.checks.allowed))return [];
  return keys.filter((k,i)=>{
    const mastered=[run.correction,run.priorCorrections].every(record=>{
      const fixes=record?.per?.[i];
      return !fixes||fixes.count===fixes.correct;
    });
    // A matching answer does not identify a preferred model. Apply the stronger
    // standard to any readout candidate, including a trial already in the queue.
    if(run.readout||run.checks.control){
      const score=result.scores?.[k];
      const before=run.checks.control?.per?.[k],after=run.checks.after?.per?.[k];
      if(!score?.consistent||score.losses!==0||!Number.isInteger(score.wins)||score.wins<2||
          !Number.isFinite(before)||!Number.isFinite(after)||before<0||after>1||after<=before)return false;
    }
    return mastered&&run.checks.allowed.includes(k)&&result.supported.includes(k);
  });
}

export function startTrial(run,teacher,data,seen,now,parent=null){
  const allowed=screened(run,teacher);
  if(run.readout!==data.readout||!allowed.length||teacher.at>now||teacher.at<run.finished||now-run.finished>14*day||data.key!==run.key)return;
  const majority=Object.values(fields).map((values,i)=>{
    const counts=values.map((_,j)=>data.train.filter(r=>r.y[i]===j).length);
    return counts.indexOf(Math.max(...counts));
  });
  return {policy:modelPolicy,key:run.key,adapter:run.adapter,at:now,teacher:hash(teacher),majority,allowed,
    ...(data.readout===fullReadout?{readout:data.readout}:{}),
    parent:parent?{key:parent.key,adapter:parent.adapter}:null,seen:identities([...seen,...data.train,...data.holdout])};
}

// Old signed proofs only contain the catalog timestamp. Newly collected rows
// also carry the original image observation. Never derive either from OCR,
// the current clock, an export date, or the latest recheck.
function clockIssue(r,trial,now){
  if(!Number.isSafeInteger(r.at)||r.at>now)return "invalidClock";
  if(r.at<=trial.at)return "oldCatalog";
  if(Object.hasOwn(r,"visionAt")){
    if(!Number.isSafeInteger(r.visionAt)||r.visionAt>now)return "invalidClock";
    if(r.visionAt<=trial.at)return "oldImage";
  }
}

// Select before running inference. Neither labels nor predictions are used to rank the rows.
export function selectFresh(trial,rows,registry,now,flow={}){
  Object.assign(flow,{input:rows.length,oldCatalog:0,oldImage:0,invalidClock:0,invalid:0,training:0,known:0,duplicate:0,overflow:0});
  const prior=new Set(trial.seen);
  const seen=new Set(trial.seen),eligible=[];
  for(const r of rows.slice().sort((a,b)=>a.at-b.at||String(a.image).localeCompare(String(b.image))||
      String(a.id).localeCompare(String(b.id))||String(a.code).localeCompare(String(b.code)))){
    const issue=clockIssue(r,trial,now);
    if(issue){flow[issue]++;continue}
    if(!valid(r.image)||!valid(r.qualityKey)||!valid(r.group)||!productText(r,trial)){flow.invalid++;continue}
    if(registry.conflicts("holdout",r)){flow.training++;continue}
    const rowKeys=ids(r);
    if(rowKeys.some(x=>prior.has(x))){flow.known++;continue}
    if(rowKeys.some(x=>seen.has(x))){flow.duplicate++;continue}
    rowKeys.forEach(x=>seen.add(x));
    eligible.push(r);
  }
  if(eligible.length<=128)return eligible;
  const selection=new Set();
  // Preserve the minimum channel, shop and group coverage in each band
  // before filling remaining slots. At most 25 rows per band are reserved.
  const reserve=pool=>{
    const selected=new Set();
    const distinct=(rows,key,n)=>{
      const values=new Set();
      for(const r of rows){
        if(values.has(r[key]))continue;
        values.add(r[key]);selected.add(r);
        if(values.size>=n)break;
      }
    };
    for(const match of Object.values(cohorts)){
      const rows=pool.filter(match);
      distinct(rows,"code",2);
      for(const r of rows.slice(0,3))selected.add(r);
    }
    distinct(pool,"code",3);
    distinct(pool,"group",10);
    for(const r of pool){
      if(selected.size>=24)break;
      selected.add(r);
    }
    for(const r of selected)selection.add(r);
  };
  reserve(eligible);
  if(trial.readout===fullReadout)for(const band of ["short","long"])
    reserve(eligible.filter(r=>nameBand(productText(r,trial))===band));
  // Reserve room for recent channels and for distinct product groups, even with a large backlog.
  const add=(key,limit)=>{
    const seen=new Set();
    for(const r of eligible){
      if(selection.size>=limit)break;
      const id=key(r);
      if(id&&!seen.has(id)){seen.add(id);selection.add(r)}
    }
  };
  add(r=>r.organic&&r.code,20);
  add(r=>r.search&&r.code,40);
  add(r=>r.group,88);
  add(r=>r.weight>1&&r.image,112);
  add(r=>r.image,128);
  flow.overflow=eligible.length-selection.size;
  return [...selection];
}
const groups=rows=>[...new Set(rows.map(r=>r.group))];
const shops=rows=>new Set(rows.map(r=>r.code)).size;
const cohorts={sold:r=>r.weight>1,organic:r=>r.organic,search:r=>r.search};
export function independent(rows){
  const segments={};
  let ready=rows.length>=24&&groups(rows).length>=10&&shops(rows)>=3;
  for(const [k,f] of Object.entries(cohorts)){
    const set=rows.filter(f);
    segments[k]={n:set.length,shops:shops(set)};
    if(set.length<3||shops(set)<2)ready=false;
  }
  return {ready,rows:rows.length,groups:groups(rows).length,shops:shops(rows),segments};
}

function checkAnswers(answers,n){
  if(!Array.isArray(answers)||answers.length!==n||!answers.every(row=>Array.isArray(row)&&row.length===keys.length&&
    keys.every((k,i)=>Number.isInteger(row[i])&&fields[k][row[i]])))throw Error("Invalid decisions");
}
function assessCohort(trial,rows,result){
  const size=independent(rows),n=rows.length;
  if(!size.ready||trial.policy!==modelPolicy||!valid(trial.key)||trial.adapter!==result.adapter||
     !valid(result.adapter)||n>128||identities(rows).length!==n*3)throw Error("Unproven forward sample");
  const actual=rows.map(r=>r.y);
  for(const a of [actual,result.baseline,result.decisions])checkAnswers(a,n);
  checkAnswers([trial.majority],1);
  if(trial.readout===fullReadout)checkAnswers(result.control,n);
  else if(trial.readout!==undefined||result.control!==undefined)throw Error("Unexpected readout control");
  if(trial.parent){
    if(!valid(trial.parent.key)||!valid(trial.parent.adapter)||result.reference?.adapter!==trial.parent.adapter)
      throw Error("Missing predecessor");
    checkAnswers(result.reference.decisions,n);
  }
  const partitions=groups(rows).map(group=>rows.flatMap((r,i)=>r.group===group?[i]:[]));
  const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
  const allowed=[],checks={};
  for(const k of trial.allowed){
    const i=keys.indexOf(k);
    if(i<0)throw Error("Unknown specialist field");
    const correct=answers=>actual.map((y,j)=>Number(answers[j][i]===y[i]));
    const candidate=correct(result.decisions);
    const controls={
      base:correct(result.baseline),majority:correct(rows.map(()=>trial.majority)),
      ...(trial.readout===fullReadout?{fixedHead:correct(result.control)}:{}),
      swapped:rows.map(row=>mean(rows.flatMap((r,j)=>r.group===row.group?[]:[Number(result.decisions[j][i]===row.y[i])]))),
      ...(trial.parent?{previous:correct(result.reference.decisions)}:{})
    };
    const evidence={};
    const score=mean(candidate);
    let accepted=score>=0.7&&new Set(result.decisions.map(r=>r[i])).size>=2;
    for(const [name,other] of Object.entries(controls)){
      const delta=candidate.map((x,j)=>x-other[j]);
      const tests=keys.length*Object.keys(controls).length;
      const byGroup=partitions.map(part=>part.reduce((s,j)=>s+delta[j],0));
      const stats=pairedEvidence(byGroup,tests);
      const channels=Object.fromEntries(Object.entries(cohorts).map(([key,match])=>
        [key,mean(rows.flatMap((r,j)=>match(r)?[delta[j]]:[]))]));
      if(!stats.passed||stats.losses||score<=mean(other)+1e-9||
        Object.values(channels).some(gain=>gain< -1e-9))accepted=false;
      evidence[name]={...stats,reference:mean(other),channels};
    }
    const classes=trial.readout===fullReadout?classReview(rows,result.control,result.decisions,i):null;
    if(classes&&!classes.safe)accepted=false;
    if(accepted)allowed.push(k);
    checks[k]={score,evidence,accepted,...(classes?{classes}:{})};
  }
  return {allowed,checks,size};
}
export function certificate(proof,teacher){
  const {trial,rows,result,at}=proof;
  const seen=new Set(trial.seen);
  if(!Number.isSafeInteger(at)||at<=trial.at||at-trial.at>14*day||
    teacher?.result?.key!==trial.key||teacher.result.adapter!==trial.adapter||trial.teacher!==hash(teacher)||
    !trial.allowed.every(k=>teacher.result.supported.includes(k))||
    rows.some(r=>clockIssue(r,trial,at)||ids(r).some(id=>seen.has(id))))
    throw Error("Expired or contaminated evidence");
  const {allowed,byName}=assess(trial,rows,result);
  if(!allowed.length)return;
  return {policy:modelPolicy,key:trial.key,adapter:trial.adapter,at,allowed,teacher:trial.teacher,proof:hash(proof),...(byName?{byName}:{})};
}

export function assess(trial,rows,result){
  const outcome=assessCohort(trial,rows,result);
  if(trial.readout!==fullReadout)return outcome;
  const {allowed}=outcome;
  // Short names used by the producer cannot borrow evidence from lengthy marketplace titles.
  const byName={short:[],long:[]};
  for(const band of Object.keys(byName)){
    const indices=rows.flatMap((r,i)=>nameBand(productText(r,trial))===band?[i]:[]);
    if(indices.length===rows.length){byName[band]=allowed.slice();continue}
    const subset=indices.map(i=>rows[i]);
    if(!independent(subset).ready)continue;
    const pick=a=>indices.map(i=>a[i]);
    const scores={adapter:result.adapter,baseline:pick(result.baseline),control:pick(result.control),decisions:pick(result.decisions)};
    if(trial.parent)scores.reference={adapter:result.reference.adapter,decisions:pick(result.reference.decisions)};
    byName[band]=assessCohort({...trial,allowed},subset,scores).allowed;
  }
  const supported=allowed.filter(k=>byName.short.includes(k)||byName.long.includes(k));
  for(const k of allowed)outcome.checks[k].accepted=supported.includes(k);
  return {...outcome,allowed:supported,byName};
}
