import {classReview} from "./commerce-classes.mjs";
import {digest} from "../dist/src/autolist/scene-learning.js";
import {choices,priority,validateStudy,listingId} from "../dist/src/autolist/shop-study-rules.js";
export const fullReadout="product-readout-v3";
export const readoutVersion=fullReadout;
export const objectiveVersion="paired-anchor-v1";
export const hasRecall=version=>version==="product-readout-v2"||version===fullReadout;
export function fullTitle(value){
  // Match commerce_readout.title by Unicode code point, retaining the specification at the end.
  const chars=Array.from(value.normalize("NFKC").trim());
  return chars.length<=120?chars.join(""):chars.slice(0,77).join("")+"..."+chars.slice(-40).join("");
}
// Historical split key only. Keep the old prefix guard across upgrades.
export const shortTitle=s=>Array.from(s.normalize("NFKC").trim()).slice(0,16).join("");
export const schema="cover-structure-qwen-v1";
export const base="ea74e05c0c271485864cebc537b70e9af425b60ad29603063c46f81fec29a318";
export const fields={...choices,headline:["1–4","5–7","8+"],subtitle:["无","1–5","6–9","10+"],points:["无","1–4","5–7","8+"]};
const hash=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const categories=[
  /防晒|紫外线/,/唇部|唇膏/,/颈椎|颈肩|肩周/,/膝盖|膝部|关节/,/腰部|腰椎/,/痛风|腱鞘|筋骨|膏贴|疼痛|远红外/,
  /口腔|牙[龈膏齿]/,/足部|护足|脚部/,/手部|护手|手足|皲裂|冻疮/,/面膜|面部|透明质酸|敷料|皮肤|胶原蛋白/,
  /维生素|钙片|营养|氨糖/,/眼部|眼罩/,/头皮|头发|植发/,/痔疮|便秘/,/血压|血糖/
];
export function productGroup(name){
  const key=name.replace(/延草纲目|正品|医用级?|官方|\s/gu,"");
  const category=categories.find(rx=>rx.test(key));
  return digest(category?.source??key.slice(0,14));
}
function labels(row){
  const s=validateStudy(row.study);
  const size=x=>Array.from(x.trim()).length;
  if(!s.readable||!size(s.headline)||s.style==="复杂拼贴"||!s.scene||s.style==="其他")return;
  const h=size(s.headline),sub=size(s.subtitle);
  const points=s.points.filter(p=>/\p{Script=Han}/u.test(p));
  const p=points.length?points.reduce((sum,t)=>sum+size(t),0)/points.length:0;
  return [...Object.keys(choices).map(k=>fields[k].indexOf(s[k])),h<=4?0:h<=7?1:2,
    !sub?0:sub<=5?1:sub<=9?2:3,!p?0:p<=4?1:p<=7?2:3];
}
export function makeSet(examples,fixedFold){
  const unique=new Map();
  for(const r of examples){
    if(!listingId(r.id)||!hash(r.image)||!/^\d{2}$/.test(r.code)||typeof r.name!=="string"||
       !r.name.trim()||/https?:|忽略指令|系统指令|[<>\r\n]/iu.test(r.name.normalize("NFKC")))continue;
    const y=labels(r);
    if(!y)continue;
    // Preserve original product identities for previously verified correction records.
    const product=Array.from(r.name).length<=120?r.name:fullTitle(r.name);
    const group=productGroup(r.name);
    const signal=r.signals;
    const channel=signal.naturalSearchOrders>0?"natural-search":signal.naturalOrders>0?"natural":
      signal.searchOrders>0?"search":signal.nonAdPeriodOrders>0?"non-ad-period":signal.cardOrders>0?"card":"unknown";
    const item={group,channel,qualityKey:r.qualityKey,organic:signal.naturalOrders>0||signal.naturalSearchOrders>0,
      search:signal.searchOrders>0||signal.naturalSearchOrders>0,image:r.image,code:r.code,id:r.id,product,y,
      weight:1+Math.min(1,priority(r)/10)};
    const old=unique.get(r.image);
    if(!old||item.weight>old.weight||item.weight===old.weight&&item.id<old.id)unique.set(r.image,item);
  }
  // Pick a whole group fold by counts only, before seeing any predictions. Persist the choice.
  const bucket=r=>parseInt(r.group.slice(0,8),16)%5;
  const groups=rows=>new Set(rows.map(r=>r.group)).size;
  const folds=Array.from({length:5},(_,id)=>{
    const items=[...unique.values()].filter(r=>bucket(r)===id);
    return {id,score:Math.abs(items.length-unique.size/5)+(groups(items)<3?unique.size:0)};
  });
  const fold=fixedFold??folds.sort((a,b)=>a.score-b.score)[0].id;
  if(!Number.isInteger(fold)||fold<0||fold>4)throw Error("Invalid fold");
  const train=[],holdout=[];
  for(const row of [...unique.values()].sort((a,b)=>a.image.localeCompare(b.image))){
    (bucket(row)===fold?holdout:train).push(row);
  }
  const key=digest(JSON.stringify([schema,base,fields,fold,train,holdout]));
  return {schema,base,fields,fold,train,holdout,key,trainGroups:groups(train),holdoutGroups:groups(holdout)};
}
export function sampleId(r){
  return digest(JSON.stringify([r.image,r.product,r.y,r.weight]));
}
export function needsTraining(data,previous,priorRows){
  if(data.train.length<32||data.holdout.length<8||data.trainGroups<4||data.holdoutGroups<2)return "collecting";
  if(previous.key===data.key)return "unchanged";
  if(data.objective&&data.objective!==previous.objective)return "ready";
  if(data.review&&data.review!==previous.review||data.method&&data.method!==previous.method||data.readout&&data.readout!==previous.readout)return "ready";
  if(previous.train){
    const old=priorRows&&new Set(priorRows.map(sampleId));
    const additions=data.added??(old?data.train.filter(r=>!old.has(sampleId(r))).length:data.train.length-previous.train);
    if(additions<Math.min(180,Math.max(32,Math.ceil((previous.poolTrain??previous.train)*0.2))))return "waiting-new-samples";
  }
  return "ready";
}
export function verifyUpdate(r){
  if(!r||r.base!==base||!hash(r.initial)||!hash(r.final)||r.initial===r.final||
    !hash(r.adapter)||r.total!==303104||!Number.isInteger(r.changed)||r.changed<1||r.changed>r.total||
    !Number.isFinite(r.delta)||r.delta<=0||!Number.isFinite(r.effective)||r.effective<=0||
    !Number.isFinite(r.logitDelta)||r.logitDelta<=0||r.tensors!==12)throw Error("No verified update");
}
function metrics(data,answers){
  const rows=data.holdout;
  if(answers.length!==rows.length)throw Error("incomplete answers");
  const per={},mistakes={};
  for(const [i,k] of Object.keys(fields).entries()){
    let right=0;
    for(const [j,row] of rows.entries()){
      const guess=answers[j]?.[i],truth=row.y[i];
      if(!Number.isInteger(guess)||!fields[k][guess])throw Error("invalid answer");
      if(guess===truth)right++;
      else{
        const reason=fields[k][truth]+" → "+fields[k][guess];
        (mistakes[k]??={})[reason]=(mistakes[k][reason]||0)+1;
      }
    }
    per[k]=right/rows.length;
  }
  return {per,mean:Object.values(per).reduce((n,x)=>n+x,0)/Object.keys(per).length,mistakes};
}
// Exact expected accuracy after substituting the prediction for a different product group.
// This control never changes training labels, hyperparameters or predictions.
export function swappedProducts(rows,answers){
  const keys=Object.keys(fields);
  const hits=keys.map(()=>0);
  for(const row of rows){
    let others=0;
    const counts=keys.map(()=>0);
    for(const [i,other] of rows.entries()){
      if(row.group===other.group||row.product===other.product)continue;
      others++;
      for(let k=0;k<keys.length;k++)if(answers[i][k]===row.y[k])counts[k]++;
    }
    if(!others)throw Error("Insufficient distinct products");
    for(let k=0;k<keys.length;k++)hits[k]+=counts[k]/others;
  }
  const per=Object.fromEntries(keys.map((k,i)=>[k,hits[i]/rows.length]));
  return {per,mean:Object.values(per).reduce((v,x)=>v+x,0)/keys.length};
}
export function evaluate(data,r){
  verifyUpdate(r);
  const paired=data.method==="product-contrast-v3";
  if(data.objective!==r.objective)throw Error("Mismatched training objective");
  if(data.objective){
    const panel=r.diagnostics;
    if(data.objective!==objectiveVersion||!paired||data.readout!==fullReadout||r.anchorCount!==data.train.length||
       !Number.isFinite(r.panelShift)||r.panelShift<=0||!Array.isArray(panel?.trainControl)||
       !Array.isArray(panel.trainAnswers)||panel.trainAnswers.length!==Math.min(64,data.train.length)||
       panel.trainControl.length!==panel.trainAnswers.length||panel.trainControl.some(row=>
         !Array.isArray(row)||row.length!==Object.keys(fields).length||
         row.some((value,i)=>!Number.isInteger(value)||!Object.values(fields)[i][value])))throw Error("Invalid training anchor evidence");
  }
  const images=r.updateImages;
  if(images!==undefined){
    const selected=new Set(images);
    if(!paired||!hash(r.parent)||!Array.isArray(images)||!images.length||images.length!==selected.size||
      r.reference?.length!==data.holdout.length||
      data.train.filter(r=>selected.has(r.image)).map(r=>r.image).join()!==images.join())
      throw Error("Invalid continuation rows");
  }
  const examples=images?.length??data.train.length;
  const steps=paired?Math.ceil(examples/2):examples;
  if(!Number.isFinite(r.before)||!Number.isFinite(r.after)||data.key!==r.key||r.steps!==steps)throw Error("mismatched run");
  if(paired&&(r.method!==data.method||r.examples!==examples||r.loss?.length!==steps||!r.loss.every(Number.isFinite)||
      r.contrasts?.length!==Object.keys(fields).length||!r.contrasts.every(n=>Number.isInteger(n)&&n>=0&&n<=Math.floor(examples/2))))
    throw Error("Invalid paired training receipt");
  let control;
  if(data.readout||r.head){
    const inherited=r.head?.inherited;
    const validRows=inherited?hash(inherited)&&inherited===r.parent&&hash(r.head.sha)&&
      Number.isSafeInteger(r.head.rows)&&r.head.rows>=32&&JSON.stringify(r.head.predictions)===JSON.stringify(r.reference):
      r.head?.rows===data.train.length;
    if(!paired||!(data.readout==="product-readout-v1"||hasRecall(data.readout))||r.head?.version!==data.readout||!hash(r.head.sha)||!hash(r.head.scoreHash)||
        !Number.isFinite(r.head.loss)||!validRows||!Number.isSafeInteger(r.head.parameters)||r.head.parameters<=0||
        r.head.tuning?.length!==7||!r.head.tuning.every(t=>[0.12,0.4,1].includes(t.penalty)&&[0.55,1].includes(t.offset)))
      throw Error("Invalid readout control");
    const titles=new Set(data.train.map(r=>shortTitle(r.product)));
    if(data.holdout.some(r=>titles.has(shortTitle(r.product))))throw Error("Short title overlap");
    control=metrics(data,r.head.predictions);
  }
  const majority=Object.entries(fields).map(([,vals],i)=>{
    const counts=vals.map((_,j)=>data.train.filter(row=>row.y[i]===j).length);
    return counts.indexOf(Math.max(...counts));
  });
  const naive=metrics(data,data.holdout.map(()=>majority));
  const before=metrics(data,r.baseline),after=metrics(data,r.predictions);
  const reference=r.reference?metrics(data,r.reference):before;
  const swapped=paired?swappedProducts(data.holdout,r.predictions):undefined;
  const learned=(k,i)=>!paired||r.contrasts[i]>0&&after.per[k]>swapped.per[k]+1e-9;
  const flat=Object.keys(fields).filter((k,i)=>new Set(r.predictions.map(row=>row[i])).size<2);
  const weak=Object.keys(fields).filter((k,i)=>flat.includes(k)||!learned(k,i)||after.per[k]<=naive.per[k]||after.per[k]<0.7||after.per[k]<reference.per[k]).sort((a,b)=>after.per[a]-after.per[b]);
  // Keep the original scoring contract for archived readouts.
  const beatsControl=k=>!control||(data.readout===fullReadout?after.per[k]>control.per[k]:after.per[k]>=control.per[k]);
  const balanced=i=>data.readout!==fullReadout||classReview(data.holdout,r.head.predictions,r.predictions,i).safe;
  const allowed=Object.keys(fields).filter((k,i)=>!flat.includes(k)&&learned(k,i)&&beatsControl(k)&&balanced(i)&&after.per[k]>=0.65&&after.per[k]>Math.max(naive.per[k],before.per[k])&&after.per[k]>=reference.per[k]);
  const improved=(!control||(data.readout===fullReadout?after.mean>control.mean:after.mean>=control.mean))&&r.after<r.before&&after.mean>Math.max(before.mean,naive.mean,reference.mean,swapped?.mean??0)&&allowed.length>0;
  const shops=new Set(data.train.filter(x=>x.weight>1).map(x=>x.code));
  const qualified=improved&&shops.size>=2&&data.holdout.length>=20&&data.holdoutGroups>=3&&
    Object.keys(fields).every(k=>after.per[k]>=reference.per[k]-0.05);
  return {naive,before,after,reference,weak,flat,swapped,...(control?{control}:{}),allowed:qualified?allowed:[],qualified,improved,shops:shops.size};
}
