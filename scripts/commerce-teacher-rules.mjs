import {digest} from "../dist/src/autolist/scene-learning.js";
import {family} from "../dist/src/autolist/shop-study-rules.js";
import {fields,shortTitle,fullTitle,fullReadout,hasRecall} from "./commerce-training-rules.mjs";
import {coveragePanel} from "./commerce-ballot-coverage.mjs";
import {reviewMistakes} from "./commerce-practice.mjs";

const keys=Object.keys(fields);
const hash=x=>digest(JSON.stringify(x));
const valid=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
export const teacherPolicy="blind-structure-v1";
const other=s=>s==="A"?"B":"A";
const phrase=values=>{
  if(!Array.isArray(values)||values.length!==keys.length)throw Error("Missing decision");
  return values.map((n,i)=>{
    if(!Number.isInteger(n)||!fields[keys[i]][n])throw Error("Unknown decision");
    return fields[keys[i]][n];
  }).join("/");
};

// Nothing from a free-text column, a test answer, or the training receipt enters the prompt.
// One extra mirrored pair detects position bias. Its answer does not add another vote.
export function makeExam(run,data){
  if(!run||run.key!==data.key||![run.key,run.adapter,run.manifest].every(valid))throw Error("Invalid training receipt");
  const answers=run.diagnostics?.trainAnswers;
  if(!answers?.length||run.review!=="vision-text-v2"||run.method!=="product-contrast-v3")return;
  reviewMistakes(data,answers);
  const examples=new Map(data.train.map(row=>[row.image,row]));
  const seed=hash([teacherPolicy,run.key,run.adapter,run.manifest]);
  const numbered=hasRecall(run.readout);
  const compact=numbered||run.diagnostics.panel==="ballot-v3";
  const choices=answers.map(({image,prediction})=>{
    const sample=examples.get(image);
    if(!valid(sample.qualityKey)||!valid(image))throw Error("Unverified sample");
    return {image,qualityKey:sample.qualityKey,group:sample.group,label:family(sample.product),truth:sample.y,
      prediction,score:sample.weight,rank:digest(seed+image)};
  }).filter(r=>r.label).sort((a,b)=>(compact?Number(differences(b)>0)-Number(differences(a)>0):0)||
    b.score-a.score||a.rank.localeCompare(b.rank));
  // Prefer genuine comparisons across distinct product groups. Historical ballots
  // retain the original ordering so existing teacher receipts are reproducible.
  const contrast=run.readout===fullReadout;
  if(contrast){
    const value=row=>row.truth.reduce((n,y,i)=>n+(row.prediction[i]===y?0:
      1+Number(["cue","setting"].includes(keys[i]))+Number(run.checks?.allowed?.includes(keys[i]))),0);
    choices.sort((a,b)=>value(b)-value(a));
  }
  const tracked=contrast&&run.diagnostics.panel==="coverage-v4";
  const targets=tracked?keys.flatMap((k,i)=>run.checks?.allowed?.includes(k)?[i]:[]):[];
  const selected=tracked?coveragePanel(choices.filter(differences),targets):[];
  if(!tracked)for(const r of choices){
    if(selected.length===6)break;
    if(contrast&&!differences(r))continue;
    if(!selected.some(x=>x.label===r.label||x.group===r.group))selected.push(r);
  }
  if(selected.length<3)return;
  const ordered=selected.sort((a,b)=>a.rank.localeCompare(b.rank));
  const rows=ordered.map((r,i)=>({...r,side:i<ordered.length/2?"A":"B"}));
  const hits=r=>targets.filter(i=>r.truth[i]!==r.prediction[i]).length;
  const repeat=rows.slice().sort((a,b)=>hits(b)-hits(a)||differences(b)-differences(a))[0];
  rows.push({...repeat,side:other(repeat.side),mirror:true});
  rows.sort((a,b)=>digest(a.rank+a.side).localeCompare(digest(b.rank+b.side)));
  const named=compact||run.diagnostics.panel==="named-v2";
  const ticket=hash(named?[seed,rows,tracked?"coverage-v6":contrast?"contrast-v5":numbered?"numbered-v4":run.diagnostics.panel]:[seed,rows]).slice(0,24);
  const lines=rows.map((r,i)=>{
    const a=phrase(r.prediction),b=phrase(r.truth);
    if(named){
      const left=r.side==="A"?r.prediction:r.truth,right=r.side==="B"?r.prediction:r.truth;
      const labels=["1风格","2布局","3线索","4场景","5主标题字数","6副标题字数","7卖点字数"];
      return (i+1)+" "+r.label+" "+keys.map((k,n)=>{
        const l=fields[k][left[n]],v=fields[k][right[n]];
        return labels[n]+(l===v?"[同 "+l+"，选T/X/U]":"[A "+l+"，B "+v+"]");
      }).join(" ");
    }
    return (i+1)+" "+r.label+" A="+(r.side==="A"?a:b)+" B="+(r.side==="A"?b:a);
  });
  const prompt=["本轮仅做电商主图结构盲评，下一轮按下一条任务办理。只做选择，不写场景或文案。每行是同一品类的两个匿名备选。",
    "独立判断手机端缩略图的商品辨识度、主次可读性、日常使用情境的合理性和信息克制。不要推断销售效果、功效或未给出的事实。",
    "每行依序评七项：画面风格、图文布局、需求表现、场景、主标题字数、副标题字数、单条卖点平均字数。",
    "每项只填一个大写字母。A或B为该项更合适的方案，T为两者都合理且相当，X为都不合适，U为信息不足。相同项只能给T、X或U。逐项判断，不能仅因左右顺序选优。",
    ...(named?["只在各编号的方括号内比较。标了‘同’代表该项两边完全一样，先为这些位置填T、X或U，再逐项核对不同的备选。"]:[]),
    ...lines,
    ...(numbered?["按题号逐行填空。每题的七项分别填一个字母，保留空格分隔，不要写任何表达式。仅输出 JSON，必须保留全部题号，原样照抄 ticket。每一个 ? 替换为 A、B、T、X、U 之一。",
      JSON.stringify({ticket,votes:Object.fromEntries(rows.map((_,i)=>[i+1,"? ? ? ? ? ? ?"]))},null,2)]:compact?["本轮输出改用二维数组。每题占一行，每行按编号从1到7分别填写七个独立的字母。每个问号替换为A、B、T、X或U之一。不要合并、删减，不要写代码或解释，直接返回下列JSON。",
      JSON.stringify({ticket,votes:rows.map(()=>Array(7).fill("?"))})]:[
    '仅返回一个JSON对象，ticket原样照抄，votes为按题号顺序的'+rows.length+'个字符串，每串恰好七个字母。不要解释，不要代码块。格式为 {"ticket":"'+ticket+'","votes":["七个字母", "其余题目依次填写"]}'])].join("\n");
  return {policy:teacherPolicy,key:run.key,adapter:run.adapter,ticket,rows,prompt,named,compact,numbered,contrast};
}
function differences(r){return r.truth.filter((v,k)=>r.prediction[k]!==v).length}

function decision(row,vote,i){
  if("TXU".includes(vote))return vote;
  if(row.prediction[i]===row.truth[i])return "invalid";
  return row.side===vote?"win":"loss";
}
export function envelope(text){
  if(typeof text!=="string"||text.length>2048)throw Error("Invalid teacher reply");
  return JSON.parse(text.trim().replace(/^(?:json\s*\n|```(?:json)?\s*\n)/i,"").replace(/\n```$/,""));
}
export function judge(exam,text){
  const reply=envelope(text);
  if(exam.numbered&&reply?.votes&&typeof reply.votes==="object"&&!Array.isArray(reply.votes)){
    const ids=exam.rows.map((_,i)=>String(i+1));
    if(Object.keys(reply.votes).join()!==ids.join())throw Error("Invalid teacher reply");
    reply.votes=ids.map(id=>reply.votes[id]);
  }
  if(exam.numbered&&Array.isArray(reply?.votes)){
    reply.votes=reply.votes.map(v=>typeof v==="string"&&/^[ABTXU](?:[ \t]+[ABTXU]){6}$/.test(v)?v.replace(/[ \t]+/g,""):v);
  }
  if(exam.compact&&Array.isArray(reply?.votes)&&reply.votes.every(row=>Array.isArray(row)&&row.length===7&&
      row.every(v=>typeof v==="string"&&/^[ABTXU]$/.test(v)))){
    reply.votes=reply.votes.map(row=>row.join(""));
  }
  if(reply?.ticket!==exam.ticket||Object.keys(reply).sort().join()!=="ticket,votes"||
     !Array.isArray(reply.votes)||reply.votes.length!==exam.rows.length||
     !reply.votes.every(x=>typeof x==="string"&&/^[ABTXU]{7}$/.test(x)))throw Error("Invalid teacher reply");
  const rows=exam.rows.map((r,j)=>({...r,answers:[...reply.votes[j]].map((v,i)=>decision(r,v,i))}));
  const samples=rows.filter(r=>!r.mirror),repeat=rows.find(r=>r.mirror);
  const original=samples.find(r=>r.image===repeat.image);
  const supported=[],scores={},fix=new Map();
  for(const [i,k] of keys.entries()){
    const tally=v=>samples.filter(r=>r.answers[i]===v).length;
    const consistent=repeat.answers[i]===original.answers[i]&&!tally("invalid");
    const wins=tally("win"),losses=tally("loss");
    const equal=samples.filter(r=>r.answers[i]==="T"&&r.truth[i]===r.prediction[i]).length;
    const adequate=consistent&&samples.length>=4&&wins+equal>=Math.ceil(samples.length*2/3)&&
      !tally("X")&&losses===0&&(!exam.contrast||wins>=Math.max(2,Math.ceil((samples.length-equal)*2/3)));
    scores[k]={consistent,wins,losses,equal,rejected:tally("X"),unknown:tally("U"),adequate};
    if(adequate)supported.push(k);
    if(!consistent)continue;
    for(const row of samples.filter(r=>r.answers[i]==="loss")){
      if(!fix.has(row.image))fix.set(row.image,{image:row.image,qualityKey:row.qualityKey,fields:[]});
      fix.get(row.image).fields.push(i);
    }
  }
  return {policy:teacherPolicy,key:exam.key,adapter:exam.adapter,ticket:exam.ticket,
    request:digest(exam.prompt),votes:reply.votes,samples:samples.length,scores,supported,corrections:[...fix.values()]};
}

export function verifyJudgment(exam,result){
  const checked=judge(exam,JSON.stringify({ticket:result.ticket,votes:result.votes}));
  if(hash(checked)!==hash(result))throw Error("Different adjudication");
  return checked;
}
export const lessonId=(r,k)=>hash([teacherPolicy,r.image,r.product,r.qualityKey,r.y,k]);
export function exerciseFrom(source,judgment,pool,spent){
  if(source.key!==judgment.key)throw Error("Different lesson source");
  const rows=new Map(pool.map(row=>[row.image,row]));
  return judgment.corrections.flatMap(item=>{
    const r=rows.get(item.image),prior=source.train.find(x=>x.image===item.image);
    if(!prior||!r||prior.qualityKey!==item.qualityKey||r.qualityKey!==prior.qualityKey||
        r.product!==prior.product||hash(r.y)!==hash(prior.y))return [];
    const focus=item.fields.filter(k=>!spent.has(lessonId(r,k)));
    return focus.length?[{...r,teacherFocus:focus}]:[];
  });
}

// Once an original training error has been confirmed by a teacher, later checkpoints
// must answer it again. Never add another loss bonus or let it increase holdout scores.
export function pastQuestions(batches){
  const tasks=new Map();
  for(const batch of batches)for(const row of batch.train)for(const i of row.teacherFocus??[]){
    const id=lessonId(row,i);
    if(!keys[i]||!fields[keys[i]][row.y[i]]||!row.product)throw Error("Invalid historical correction");
    tasks.set(id,{id,product:row.product,i,expected:row.y[i]});
  }
  const ordered=[...tasks.values()].sort((a,b)=>a.id.localeCompare(b.id));
  return {tasks:ordered,products:[...new Set(ordered.map(t=>t.product))]};
}
// Only constrain an existing, independently verified training label. Never import
// an answer from chat. Conflicts are checked against the actual model input.
export function trainingRecall(data,history){
  const verified=new Set(history.tasks.map(t=>t.id));
  const title=data.readout===fullReadout?fullTitle:shortTitle;
  const tasks=[];
  for(const r of data.train)for(const i of keys.keys()){
    if(!r.teacherFocus?.includes(i)&&!verified.has(lessonId(r,i)))continue;
    if(data.train.some(x=>title(x.product)===title(r.product)&&x.y[i]!==r.y[i]))continue;
    tasks.push([r.image,i]);
  }
  return tasks;
}
export function scorePast(history,settings,answers){
  if(!history.tasks.length&&!settings.priorProducts&&!answers)return;
  if(!Array.isArray(settings.priorProducts)||hash(settings.priorProducts)!==hash(history.products)||
      !Array.isArray(answers)||answers.length!==history.products.length)throw Error("Missing prior correction tests");
  const byProduct=new Map(history.products.map((s,i)=>[s,answers[i]]));
  const per={};
  let correct=0;
  for(const task of history.tasks){
    const predicted=byProduct.get(task.product)?.[task.i];
    if(!Number.isInteger(predicted)||!fields[keys[task.i]][predicted])throw Error("Invalid prior correction test");
    const item=per[task.i]??={correct:0,count:0};
    const hit=Number(predicted===task.expected);
    correct+=hit;
    item.count++;
    item.correct+=hit;
  }
  return {count:history.tasks.length,correct,per,questions:hash(history.tasks)};
}
