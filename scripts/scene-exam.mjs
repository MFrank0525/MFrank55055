import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {library,digest} from "../dist/src/autolist/scene-learning.js";
import {modelBusy} from "../dist/src/autolist/scene-priority-action.js";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {questions,examId} from "../dist/src/autolist/scene-exam-rules.js";
import {assertSceneDemandCue} from "../dist/src/autolist/scene-demand-rules.js";
import {validateRecords,LOCAL_QWEN_SCENE_MODEL,callLocalQwen} from "../dist/src/autolist/qwen-scene-planner.js";
import {eligible,chooseFive,reviewPrompt,reviewSchema,ratePool} from "../dist/src/autolist/scene-selection-rules.js";

export const suite=digest(JSON.stringify([examId,questions]));
export function parseAnswer(line,q){
  const raw=JSON.parse(line);
  if(Object.keys(raw).length!==6)throw Error("Wrong field count");
  const [s]=validateRecords({scenes:[raw]},{disallowedExactUserNeeds:[q.product]},1);
  if(s.locationConcept!==q.location||s.userNeed!==q.task)throw Error("Wrong target");
  assertSceneDemandCue(q.task,s.consumerMoment,s.environment,s.interaction);
  return s;
}

export async function inference(root,key,prompts,exam,signal){
  if(!/^[a-f0-9]{64}$/.test(key))throw Error("Invalid adapter ID");
  const proc=spawn(path.join(root,"../venv/bin/python"),["-u","scripts/scene-lora.py","--adapter",key,"--batch"],
    {stdio:["pipe","pipe","pipe"],signal,timeout:600000});
  let out="",err="";
  proc.stdout.on("data",d=>out+=d);
  proc.stderr.on("data",d=>err=(err+d).slice(-500));
  proc.stdin.on("error",()=>{});
  proc.stdin.end(JSON.stringify({prompts,exam}));
  const code=await new Promise((resolve,reject)=>{proc.once("error",reject);proc.once("close",resolve)});
  if(code!==0)throw Error("Local adapter failed: "+err);
  const result=JSON.parse(out.trim().split("\n").at(-1));
  if(result.adapter!==key||result.after.length!==prompts.length||exam&&result.before.length!==prompts.length)
    throw Error("Adapter response mismatch");
  return result;
}

export async function offline(root,work){
  const stop=new AbortController();
  function check(){try{if(modelBusy(root,30000)||fs.existsSync(path.join(root,"pause-training")))stop.abort();}catch{stop.abort();}}
  check();
  const timer=setInterval(check,200);
  try{stop.signal.throwIfAborted();return await work(stop.signal);}
  finally{clearInterval(timer);}
}

export async function judge(product,task,pool,signal){
  try{
  const result=await callLocalQwen({model:LOCAL_QWEN_SCENE_MODEL,host:"http://127.0.0.1:11434",timeoutMs:90000,
    yieldSignal:signal,think:false,promptText:reviewPrompt(product,task,pool),format:reviewSchema(Object.keys(pool))});
  return ratePool(pool,result.payload);
  }catch(error){
    const items=Object.entries(pool);
    if(!(error instanceof SyntaxError)||items.length<2)throw error;
    const at=Math.ceil(items.length/2);
    return [...await judge(product,task,Object.fromEntries(items.slice(0,at)),signal),
      ...await judge(product,task,Object.fromEntries(items.slice(at)),signal)];
  }
}

export async function grade(lines,signal,review=judge){
  const arms=Object.keys(lines);
  const score=Object.fromEntries(arms.map(k=>[k,{valid:0,qualified:0,sets:0,total:0,focus:0,byProduct:[],rows:[]}]));
  for(let start=0;start<questions.length;start+=5){
    const group=questions.slice(start,start+5);
    const entries=new Map();
    for(const arm of arms){
      if(lines[arm].length!==questions.length)throw Error("Wrong exam length");
      for(const [index,q] of group.entries()){
        try{
          const s=parseAnswer(lines[arm][start+index],q);
          const key=digest(JSON.stringify(s));
          if(!entries.has(key))entries.set(key,{s,arms:[]});
          entries.get(key).arms.push(arm);
          score[arm].valid++;
        }catch(error){score[arm].rows.push({index:start+index,error:String(error)});}
      }
    }
    const samples=[...entries.keys()].sort().map(key=>entries.get(key));
    const pool=Object.fromEntries(samples.map((x,i)=>["s"+(i+1),x.s]));
    const rated=samples.length?await review(group[0].product,group[0].task,pool,signal):[];
    for(const arm of arms){
      const rows=rated.filter((r,i)=>samples[i].arms.includes(arm));
      const pass=rows.filter(eligible),a=score[arm];
      a.rows.push(...rows);
      a.qualified+=pass.length;
      a.byProduct.push(pass.length);
      a.total+=pass.reduce((sum,r)=>sum+r.total,0);
      a.focus+=pass.reduce((sum,r)=>sum+r.scores.focus,0);
      if(chooseFive(pass).length===5)a.sets++;
    }
  }
  return score;
}

export function beats(next,prior){
  return next.valid>=prior.valid && next.qualified>=16 && next.qualified>=prior.qualified &&
    next.focus>=prior.focus && next.sets>=Math.max(1,prior.sets) && next.total>prior.total &&
    next.byProduct.length===4 && next.byProduct.every((n,i)=>n>=Math.max(3,prior.byProduct[i]));
}

export async function examine(root,key,incumbent,signal,fixture){
  const result=fixture??await inference(root,key,questions.map(q=>q.prompt),true,signal);
  if(result.adapter!==key)throw Error("Mismatched test");
  const lines={base:result.before,candidate:result.after};
  if(incumbent&&incumbent!==key)lines.incumbent=(await inference(root,incumbent,questions.map(q=>q.prompt),false,signal)).after;
  const scores=await grade(lines,signal);
  const passed=beats(scores.candidate,scores.base)&&(!scores.incumbent||beats(scores.candidate,scores.incumbent));
  const report={suite,examId,key,incumbent,passed,scores,lines,at:new Date().toISOString()};
  const file=path.join(root,"exams",suite,key+"-"+digest(JSON.stringify(report))+".json");
  atomicWriteJson(file,report);
  return {file,passed,scores:Object.fromEntries(Object.entries(scores).map(([k,{rows,...score}])=>[k,score]))};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [key]=process.argv.slice(2);
  console.log(await offline(library,signal=>examine(library,key,null,signal)));
}
