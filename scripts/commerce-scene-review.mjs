// Compare the student's practice with the original local interpretation of the
// same task and location. No names, exam questions, free text or shop data leave the Mac.
import fs from "node:fs";
import path from "node:path";
import {library,digest,loadCase,productKey,isHoldout} from "../dist/src/autolist/scene-learning.js";
import {webDirectory,webQuestionKey} from "../dist/src/autolist/scene-web-queue.js";
import {SCENE_LOCATION_CONCEPTS} from "../dist/src/autolist/scene-location-rules.js";
import {family} from "../dist/src/autolist/shop-study-rules.js";
import {eligible} from "../dist/src/autolist/scene-selection-rules.js";
import {root,save,load,busy} from "./shop-study-collect.mjs";
import {queueExam,verifyDelivery} from "./commerce-teacher.mjs";
import {envelope,teacherPolicy} from "./commerce-teacher-rules.mjs";

const hash=x=>digest(JSON.stringify(x));
const valid=k=>typeof k==="string"&&/^[a-f0-9]{64}$/.test(k);
const file=id=>"training/scene-review/"+id+".json";
const version="scene-action-comparison-1";
const context=["正午","强光","日光","阳光","直射","反射","遮阳伞","草坪","野餐","沙滩","海面","树影","无树荫","无遮挡","雪后","低温","潮湿","寒风","暖气","冷水","干燥","长时间","久坐","低头","伏案","站台","窗边","空调","会议","办公","洗手","夜晚"];
const response=["移至","起身","折叠椅","树荫","阴影","阴凉","调整坐姿","帽檐","遮挡","压低","拉下","窗帘","抬手","面部","后颈","颈部","肩部","抬头","伸展","转头","放下","收起","坐直","双手","手套","袖口","脱下","擦干","毛巾","嘴唇","下唇","轻触","喝水","远眺"];
const tags=(text,bank)=>bank.filter(k=>text.includes(k)).sort((a,b)=>text.indexOf(a)-text.indexOf(b)).slice(0,5).join("、");
function outline(s){
  const cue=tags(s.consumerMoment+" "+s.environment,context),act=tags(s.interaction,response);
  if(cue&&act)return cue+" / "+act;
}
export function sceneBallot(id,c,parent){
  if(!valid(id)||c.lesson?.source!=="deepseek-web"||c.product!==parent.product||
      parent.task!==c.task||c.version!==parent.version||isHoldout(productKey(c.product)))return;
  webQuestionKey(parent);
  const label=family(c.product);
  if(!label||label!==family(c.task))return;
  const pairs=[];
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
  }
  if(pairs.length<2)return;
  const ticket=hash([version,id,pairs]).slice(0,24);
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
  const result={};
  for(const [k,name] of ["motive","action"].entries()){
    const counts={win:0,loss:0,tie:0,uncertain:0,conflict:0};
    const pick=i=>votes[i][k]===exam.rows[i].side?"win":/[AB]/.test(votes[i][k])?"loss":votes[i][k];
    for(const [i,r] of exam.rows.entries()){
      if(r.side!=="A")continue;
      const j=exam.rows.findIndex(x=>x.i===r.i&&x.side==="B");
      const a=pick(i);
      counts[a!==pick(j)?"conflict":a==="T"?"tie":["U","X"].includes(a)?"uncertain":a]++;
    }
    result[name]=counts;
  }
  return {votes,result};
}

function rebuild(dir,id){
  const c=loadCase(dir,id);
  const exam=sceneBallot(id,c,loadCase(dir,c.lesson.parent));
  if(!exam)throw Error("local-job");
  return exam;
}
export function sceneQuestion(job,dir){
  if(dir!==library||!valid(job.caseId)||job.kind!=="scene-pair")throw Error("local-job");
  const exam=rebuild(dir,job.caseId);
  if(job.ticket!==exam.ticket||job.key!==hash([teacherPolicy,exam.key,exam.ticket])||job.request!==digest(exam.prompt))throw Error("local-job");
  const prior=load(file(job.caseId));
  if(prior)verify(exam,prior);
  return {ticket:exam.ticket,prompt:exam.prompt,done:!!prior,receipt:prior?hash(prior):undefined,receive(text,meta){
    if(prior||load(file(exam.key)))throw Error("missing-receipt");
    let grades;
    try{grades=gradeScenes(exam,text)}catch{throw Error("invalid-reply")}
    if(!grades)return null;
    const item={...meta,request:job.request,ticket:exam.ticket,...grades};
    verify(exam,item);
    save(file(exam.key),item);
    return hash(item);
  }};
}
function verify(exam,item){
  verifyDelivery(exam,item);
  const grade=gradeScenes(exam,JSON.stringify({ticket:item.ticket,votes:item.votes}));
  if(item.request!==digest(exam.prompt)||!grade||hash(grade.result)!==hash(item.result))throw Error("invalid-reply");
}

// Only a finished teacher lesson on the training side can be compared. This
// diagnostic cannot grant an adapter access to production or supply target text.
export function prepareSceneReview(jobs){
  if(busy()||jobs.some(j=>["ready","waiting","held"].includes(j.phase))||
      [library,root].some(dir=>fs.existsSync(path.join(dir,"pause-training")))||
      fs.existsSync(path.join(webDirectory(library),"pause")))return;
  const folder=path.join(library,"cases");
  if(!fs.existsSync(folder))return;
  const done=new Set(jobs.filter(j=>j.kind==="scene-pair").map(j=>j.caseId));
  for(const f of fs.readdirSync(folder).sort()){
    const id=f.slice(0,-5);
    if(!valid(id)||done.has(id)||!f.endsWith(".json"))continue;
    const c=loadCase(library,id);
    if(c.lesson?.source!=="deepseek-web")continue;
    const parent=loadCase(library,c.lesson.parent);
    if(!jobs.some(j=>j.key===webQuestionKey(parent)&&j.phase==="received"))continue;
    const exam=sceneBallot(id,c,parent);
    if(exam)return queueExam(library,exam,Date.now(),"scene-pair");
  }
}
export function sceneReviewLines(jobs){
  const job=jobs.filter(j=>j.kind==="scene-pair").at(-1);
  if(!job)return [];
  const item=load(file(job.caseId));
  if(!item)return ["场景练习换位盲评"+({held:"等待人工处理",rejected:"答卷已隔离",ready:"已入队"}[job.phase]??"等待核对原答卷")+"。",""];
  const exam=rebuild(library,job.caseId);
  verify(exam,item);
  const line=(key,name)=>{
    const v=item.result[key];
    return name+"胜 "+v.win+"、负 "+v.loss+"、平 "+v.tie+"、无法判断 "+v.uncertain+"、换位冲突 "+v.conflict;
  };
  return ["DeepSeek 换位盲评最近一份场景练习，共 "+exam.rows.length/2+" 对同地点备选。"+
    line("motive","需求表现")+"。"+line("action","动作回应")+"。仅诊断训练题，不能授权生产或证明转化。",""];
}
