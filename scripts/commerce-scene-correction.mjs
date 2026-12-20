// All prompts use the original keyword allowlist. Full scenes stay local.
import {digest,productKey,isHoldout} from "../dist/src/autolist/scene-learning.js";
import {webQuestionKey} from "../dist/src/autolist/scene-web-queue.js";
import {SCENE_LOCATION_CONCEPTS} from "../dist/src/autolist/scene-location-rules.js";
import {family} from "../dist/src/autolist/shop-study-rules.js";
import {eligible} from "../dist/src/autolist/scene-selection-rules.js";
import {sceneExample,productIdentity} from "../dist/src/autolist/scene-evidence.js";
import {examProducts} from "../dist/src/autolist/scene-exam-rules.js";
import {envelope} from "./commerce-teacher-rules.mjs";

const hash=x=>digest(JSON.stringify(x));
const valid=k=>typeof k==="string"&&/^[a-f0-9]{64}$/.test(k);
const version="scene-action-comparison-1";
const context=["正午","强光","日光","阳光","直射","反射","遮阳伞","草坪","野餐","沙滩","海面","树影","无树荫","无遮挡","雪后","低温","潮湿","寒风","暖气","冷水","干燥","长时间","久坐","低头","伏案","站台","窗边","空调","会议","办公","洗手","夜晚"];
const response=["移至","起身","折叠椅","树荫","阴影","阴凉","调整坐姿","帽檐","遮挡","压低","拉下","窗帘","抬手","面部","后颈","颈部","肩部","抬头","伸展","转头","放下","收起","坐直","双手","手套","袖口","脱下","擦干","毛巾","嘴唇","下唇","轻触","喝水","远眺"];
const tags=(text,bank)=>bank.filter(k=>text.includes(k)).sort((a,b)=>text.indexOf(a)-text.indexOf(b)).slice(0,5).join("、");
function outline(s){
  const cue=tags(s.consumerMoment+" "+s.environment,context),act=tags(s.interaction,response);
  if(cue&&act)return cue+" / "+act;
}
function selection(id,c,parent){
  if(!valid(id)||c.lesson?.source!=="deepseek-web"||c.product!==parent.product||
      parent.task!==c.task||c.version!==parent.version||isHoldout(productKey(c.product))||isHoldout(productIdentity(c.product))||
      examProducts.some(q=>productIdentity(q.product)===productIdentity(c.product)))return;
  webQuestionKey(parent);
  const label=family(c.product);
  if(!label||label!==family(c.task))return;
  const pairs=[],sources=[];
  for(const item of c.reviewed){
    if(c.lesson.origins[item.id]?.source!=="practice"||item.scene.userNeed!==c.task)continue;
    const place=item.scene.locationConcept;
    if(!SCENE_LOCATION_CONCEPTS.includes(place)||pairs.some(r=>r.place===place))continue;
    const old=parent.reviewed.filter(x=>x.scene.locationConcept===place&&x.scene.userNeed===c.task&&eligible(x))
      .sort((a,b)=>b.total-a.total)[0];
    if(!old)continue;
    const a=outline(item.scene),b=outline(old.scene);
    if(!a||!b||a===b)continue;
    pairs.push({a,b,place});
    sources.push({item,old});
  }
  if(pairs.length<2)return;
  return {pairs,sources,label};
}
export function sceneBallot(id,c,parent){
  const s=selection(id,c,parent);
  if(s)return ballot(id,s.label,s.pairs,version);
}
function ballot(id,label,pairs,policy){
  const ticket=hash([policy,id,pairs]).slice(0,24);
  const rows=pairs.flatMap(({place,a,b},i)=>[{i,place,a,b,side:"A"},{i,place,a:b,b:a,side:"B"}])
    .sort((a,b)=>hash([ticket,a]).localeCompare(hash([ticket,b])));
  const prompt=["仅做本轮电商场景盲评。商品类别为"+label+"。每个备选只包含环境线索和人物动作的关键词。",
    "每行分别选出更能体现购买动机的一方、动作更能自然回应环境的一方。每行恰好两个大写字母。A 或 B 表示选优，T 都合理且相当，X 都不合理，U 证据不足。不推断功效或销量。",
    ...rows.map((r,i)=>(i+1)+" "+r.place+" A["+r.a+"] B["+r.b+"]"),
    "只输出 JSON，保留 ticket，逐行替换问号，不要解释。",JSON.stringify({ticket,votes:rows.map(()=>"??")})].join("\n");
  return {key:id,ticket,rows,prompt,named:true};
}

export function gradeScenes(exam,text){
  const reply=envelope(text);
  if(reply?.ticket!==exam.ticket||Object.keys(reply).sort().join()!=="ticket,votes")throw Error("invalid-reply");
  const votes=reply.votes;
  if(!Array.isArray(votes)||votes.length!==exam.rows.length||votes.some(v=>typeof v!=="string"||!/^[ABTXU]{2}$/.test(v)))return null;
  const details=outcomes(exam,votes),result={};
  for(const name of ["motive","action"]){
    const counts={win:0,loss:0,tie:0,uncertain:0,conflict:0};
    for(const row of details)counts[row[name]]++;
    result[name]=counts;
  }
  if(exam.targets){
    result.diagnoses=exam.diagnoses;
    result.corrections=exam.targets.map((target,i)=>{
      const [practice,anchor]=details.slice(i*2,i*2+2);
      const status=assess(practice,anchor);
      return {...target,practice,anchor,status};
    });
  }
  return {votes,result};
}

// Resolve each axis separately. A mirror conflict about need never erases
// an action win, and neither can turn a disputed shot into a positive.
function outcomes(exam,votes){
  const details=[];
  for(const [i,r] of exam.rows.entries()){
    if(r.side!=="A")continue;
    const j=exam.rows.findIndex(x=>x.i===r.i&&x.side==="B");
    const axis=k=>{
      const pick=n=>votes[n][k]===exam.rows[n].side?"win":/[AB]/.test(votes[n][k])?"loss":votes[n][k];
      const a=pick(i);
      return a!==pick(j)?"conflict":a==="T"?"tie":["U","X"].includes(a)?"uncertain":a;
    };
    details[r.i]={place:r.place,motive:axis(0),action:axis(1)};
  }
  return details;
}
function assess(practice,anchor){
  const values=[practice.motive,practice.action,anchor.motive,anchor.action];
  if(values.includes("conflict"))return "conflict";
  if(values.includes("uncertain"))return "unproven";
  if(values.includes("loss")||anchor.action!=="win")return "regressed";
  return practice.motive==="win"?"improved":"unproven";
}

// The teacher supplies no new facts or prose. Borrow only the same-task,
// same-location winning context. Freeze the student's successful action.
export function sceneCorrection(id,c,parent,marks,rejected=()=>false){
  if(hash(c)!==id||hash(parent)!==c.lesson?.parent||parent.revision!==c.revision)return;
  const s=selection(id,c,parent);
  if(!s)return;
  const first=ballot(id,s.label,s.pairs,version);
  const check=gradeScenes(first,JSON.stringify({ticket:first.ticket,votes:marks.votes}));
  if(!check||hash(check.result)!==hash(marks.result))throw Error("invalid-reply");
  const records=outcomes(first,marks.votes),pairs=[],targets=[];
  for(const [i,r] of records.entries()){
    if([r.motive,r.action].includes("conflict")){r.status="conflict";continue}
    if(r.motive!=="loss"){r.status="skip";continue}
    r.status="insufficient";
    const {item,old}=s.sources[i],{a,b,place}=s.pairs[i];
    if(r.action!=="win"||!eligible(item)||rejected(id,item)||rejected(c.lesson.parent,old))continue;
    const {consumerMoment,environment}=old.scene;
    const scene={...item.scene,consumerMoment,environment};
    if(![item.scene,old.scene,scene].every(x=>sceneExample(c.product,c.task,x)))continue;
    const fixed=outline(scene);
    if(!fixed||fixed===a||fixed===b)continue;
    Object.assign(r,{status:"retest",scene});
    targets.push({place,student:item.id,reference:old.id,sceneHash:hash(scene)});
    pairs.push({place,a:fixed,b:a},{place,a:fixed,b});
  }
  if(!pairs.length)return {records};
  const exam=ballot(id,s.label,pairs,["scene-motive-retest-1",first.ticket,hash(check),targets]);
  const diagnoses=records.map(({scene,...r})=>r);
  return {records,exam:{...exam,targets,diagnoses}};
}
