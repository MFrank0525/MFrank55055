import {digest} from "../dist/src/autolist/scene-learning.js";
import {day} from "../dist/src/autolist/shop-study-rules.js";
import {modelPolicy,pairedEvidence} from "../dist/src/autolist/shop-study-benefit.js";
import {fields} from "./commerce-training-rules.mjs";

const hash=x=>digest(JSON.stringify(x));
const keys=Object.keys(fields);
const valid=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
export const productText=r=>(r.product??r.name).normalize("NFKC").trim().slice(0,16);
const ids=r=>[digest("image/"+r.image),digest("id/"+r.id),digest("name/"+productText(r).replace(/\s/g,""))];
export const identities=rows=>[...new Set(rows.flatMap(ids))].sort();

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
    return mastered&&run.checks.allowed.includes(k)&&result.supported.includes(k);
  });
}

export function startTrial(run,teacher,data,seen,now,parent=null){
  const allowed=screened(run,teacher);
  if(!allowed.length||teacher.at>now||teacher.at<run.finished||now-run.finished>14*day||data.key!==run.key)return;
  const majority=Object.values(fields).map((values,i)=>{
    const counts=values.map((_,j)=>data.train.filter(r=>r.y[i]===j).length);
    return counts.indexOf(Math.max(...counts));
  });
  return {policy:modelPolicy,key:run.key,adapter:run.adapter,at:now,teacher:hash(teacher),majority,allowed,
    parent:parent?{key:parent.key,adapter:parent.adapter}:null,seen:identities([...seen,...data.train,...data.holdout])};
}

// Select before running inference. Neither labels nor predictions are used to rank the rows.
export function selectFresh(trial,rows,registry,now){
  const seen=new Set(trial.seen),eligible=[];
  for(const r of rows.slice().sort((a,b)=>a.at-b.at||a.image.localeCompare(b.image))){
    if(!Number.isSafeInteger(r.at)||r.at<=trial.at||r.at>now||!valid(r.image)||!valid(r.qualityKey)||
       !valid(r.group)||!productText(r)||registry.conflicts("holdout",r))continue;
    const rowKeys=ids(r);
    if(rowKeys.some(x=>seen.has(x)))continue;
    rowKeys.forEach(x=>seen.add(x));
    eligible.push(r);
  }
  if(eligible.length<=128)return eligible;
  const selection=new Set();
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
export function assess(trial,rows,result){
  const size=independent(rows),n=rows.length;
  if(!size.ready||trial.policy!==modelPolicy||!valid(trial.key)||trial.adapter!==result.adapter||
     !valid(result.adapter)||n>128||identities(rows).length!==n*3)throw Error("Unproven forward sample");
  const actual=rows.map(r=>r.y);
  for(const a of [actual,result.baseline,result.decisions])checkAnswers(a,n);
  checkAnswers([trial.majority],1);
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
    if(accepted)allowed.push(k);
    checks[k]={score,evidence,accepted};
  }
  return {allowed,checks,size};
}
export function certificate(proof,teacher){
  const {trial,rows,result,at}=proof;
  const seen=new Set(trial.seen);
  if(!Number.isSafeInteger(at)||at<=trial.at||at-trial.at>14*day||
    teacher?.result?.key!==trial.key||teacher.result.adapter!==trial.adapter||trial.teacher!==hash(teacher)||
    !trial.allowed.every(k=>teacher.result.supported.includes(k))||
    rows.some(r=>!Number.isSafeInteger(r.at)||r.at<=trial.at||r.at>at||ids(r).some(id=>seen.has(id))))
    throw Error("Expired or contaminated evidence");
  const {allowed}=assess(trial,rows,result);
  if(!allowed.length)return;
  return {policy:modelPolicy,key:trial.key,adapter:trial.adapter,at,allowed,teacher:trial.teacher,proof:hash(proof)};
}
