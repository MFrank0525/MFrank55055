import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {execFileSync} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";
import {analysisDelay,markAnalysis} from "../dist/src/browser/analysis-pace.js";
import {library,loadCase,digest} from "../dist/src/autolist/scene-learning.js";
import {webQuestionKey,webDirectory} from "../dist/src/autolist/scene-web-queue.js";
import {teacherRequest,parseReferences} from "../dist/src/autolist/scene-lesson-action.js";
import {enqueue,pendingTeacherCases} from "../dist/src/autolist/scene-queue-action.js";
import {modelBusy} from "../dist/src/autolist/scene-priority-action.js";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {acquireBrowserProfileLease,releaseBrowserProfileLease} from "../dist/src/browser/profile-lease.js";
import {SCENE_LOCATION_CONCEPTS} from "../dist/src/autolist/scene-location-rules.js";
import {jobMode} from "./teacher-mode.mjs";
import {profile,conversation,withTab,inspect,submit,restoreTopic,origin} from "./scene-web-browser.mjs";

const read=file=>JSON.parse(fs.readFileSync(file,"utf8"));
export const binding=root=>{
  const file=path.join(webDirectory(root),"topic.json");
  if(!fs.existsSync(file))return null;
  const {url}=read(file);
  if(!conversation(url))throw Error("invalid-binding");
  return url;
};
export function webJobs(root){
  const dir=path.join(webDirectory(root),"questions");
  if(!fs.existsSync(dir))return [];
  return fs.readdirSync(dir).filter(name=>/^[0-9a-f]{64}\.json$/.test(name)).map(name=>{
    const job=read(path.join(dir,name));
    if(job.key+".json"!==name || !/^[0-9a-f]{64}$/.test(job.caseId) ||
      !["ready","waiting","held","received","rejected"].includes(job.phase))throw Error("invalid-web-job");
    return job;
  }).sort((a,b)=>a.created-b.created);
}
export function webStatus(root){
  const jobs=webJobs(root);
  return {bound:!!binding(root),paused:fs.existsSync(path.join(webDirectory(root),"pause")),
    ready:jobs.filter(j=>j.phase==="ready").length,waiting:jobs.filter(j=>j.phase==="waiting").length,
    received:jobs.filter(j=>j.phase==="received").length,rejected:jobs.filter(j=>j.phase==="rejected").length,
    holds:jobs.filter(j=>j.phase==="held").map(j=>j.reason)};
}

export function decodeReply(text,ticket){
  const code=text.trim().replace(/^(?:json\s*\n|```(?:json)?\s*\n)/i,"").replace(/\n```$/,"");
  const reply=JSON.parse(code);
  const scenes=parseReferences(reply,ticket);
  const locations=new Set();
  for(const row of scenes){
    const [place,...parts]=row.split("|").map(p=>p.trim());
    if(!SCENE_LOCATION_CONCEPTS.includes(place)||parts.length!==4||parts.some(p=>p.length<4||p.length>32))
      throw Error("invalid-fields");
    locations.add(place);
  }
  if(locations.size!==5)throw Error("duplicate-places");
  return {ticket,scenes};
}

const services={withTab,inspect,submit,restoreTopic,now:Date.now};
const unsentPair=j=>j.kind==="scene-pair"&&j.phase==="ready"&&!j.attempted;
const known=new Set(["platform-hold","wrong-topic","browser-unavailable","expected-one-project-tab",
  "login-or-editor","draft-changed","page-changed","timeout","invalid-reply","manual-interruption","local-job",
  "mode-unavailable","not-production","missing-receipt","topic-changed","invalid-binding","not-ready","draft-present"]);

// Diagnostics retain only the ballot shape, never chat text.
export function ballotShape(text){
  const source=text.trim().replace(/^(?:json\s*\n|```(?:json)?\s*\n)/i,"").replace(/\n```$/,"");
  let parsed;
  try{parsed=JSON.parse(source)}catch{return {type:source.includes(".replace(")?"expression":"invalid-json"}}
  const v=parsed?.votes,rows=Array.isArray(v)?v:Object.values(v??{});
  return {type:Array.isArray(v)?"array":"keyed",rows:rows.length,
    sizes:rows.slice(0,10).map(s=>Array.isArray(s)?s.length:typeof s==="string"?s.replace(/\s/g,"").length:null)};
}

// An old parser failure with two identical readings can be inspected again.
export function recoverableBallot(job,now){
  return job?.kind==="commerce"&&job.phase==="held"&&job.reason==="invalid-reply"&&
    job.checkedFormat!==2&&[job.topic,job.baseline,job.request,job.replyHash].every(x=>/^[0-9a-f]{64}$/.test(x))&&
    /^[0-9a-f]{24}$/.test(job.ticket)&&[job.attempted,job.observed,job.heldAt].every(Number.isSafeInteger)&&
    job.attempted>0&&job.attempted<=job.observed&&job.observed+5000<=job.heldAt&&job.heldAt<=now;
}

// Pause only the time budget for an already dispatched ticket. The original
// attempt timestamp and identity remain part of the immutable delivery proof.
const interrupted=signal=>signal?.aborted&&signal.reason?.message!=="worker-timeout";
function recordYield(dir,job,now){
  if(job.phase!=="waiting"||!job.attempted||job.productionPauseAt!==undefined)return;
  const start=job.resumeTime??job.attempted;
  if(!Number.isSafeInteger(now)||now<start||now-start>15*60_000)return;
  atomicWriteJson(path.join(dir,"questions",job.key+".json"),{...job,productionPauseAt:now});
}
export function markTeacherYield(root,now=Date.now()){
  const dir=webDirectory(root);
  if(!fs.existsSync(path.join(dir,"questions"))||fs.existsSync(path.join(dir,"pause")))return "idle";
  const lease={leaseFile:path.join(dir,"owner.json")};
  try{acquireBrowserProfileLease(lease)}catch{return "busy"}
  try{
    const jobs=webJobs(root).filter(j=>j.phase==="waiting"||j.phase==="held");
    if(jobs.length!==1||jobs[0].phase!=="waiting")return "idle";
    recordYield(dir,jobs[0],now);
    return "yielded";
  }finally{releaseBrowserProfileLease(lease)}
}

// One read-only confirmation for an observed ballot. Never let this callback
// navigate or pick up a new ticket if the queue changed while disconnected.
export async function settleReply(root,io=services,signal,wait=delay){
  const waiting=webJobs(root).filter(j=>j.phase==="waiting");
  const job=waiting[0];
  if(waiting.length!==1||!job.observed||!job.replyHash||!job.attempted)return "idle";
  try{await wait(5000+analysisDelay(),undefined,{signal})}
  catch(error){if(!signal?.aborted)throw error}
  if(signal?.aborted){
    if(interrupted(signal))markTeacherYield(root,io.now());
    return "yielded";
  }
  return webTick(root,io,signal,job);
}

// A pass sends OR reads one message. Between passes Chrome stays open without a connection.
export async function webTick(root,io=services,signal,observed){
  const dir=webDirectory(root);
  const paused=()=>fs.existsSync(path.join(dir,"pause"));
  if(paused()||!fs.existsSync(path.join(dir,"questions")))return "idle";
  if(signal?.aborted){
    if(interrupted(signal))markTeacherYield(root,io.now());
    return "yielded";
  }
  const lease={leaseFile:path.join(dir,"owner.json")};
  acquireBrowserProfileLease(lease);
  try{
    const jobs=webJobs(root);
    const held=jobs.filter(j=>j.phase==="held"),waiting=jobs.filter(j=>j.phase==="waiting");
    const recovering=held.length===1&&!waiting.length&&recoverableBallot(held[0],io.now());
    if((held.length&&!recovering)||waiting.length>1)return "held";
    // An unfinished draft owns the editor. Never let a newer question overwrite it.
    const draft=jobs.find(j=>j.phase==="ready"&&j.draftProof);
    const job=held[0]??waiting[0]??draft??jobs.find(j=>j.phase==="ready"&&!unsentPair(j))??jobs.find(unsentPair);
    if(!job)return "idle";
    if(observed&&(job.phase!=="waiting"||!job.attempted||!job.replyHash||
        ["key","ticket","attempted","topic","observed","replyHash"].some(k=>job[k]!==observed[k])))return "idle";
    const save=changes=>{
      Object.assign(job,changes);
      atomicWriteJson(path.join(dir,"questions",job.key+".json"),job);
    };
    const yieldNow=Error("teacher-yield");
    const guard=()=>{
      if(paused())throw Error("manual-interruption");
      if(signal?.aborted||modelBusy(root,120000))throw yieldNow;
    };
    if(job.phase==="waiting"&&job.productionPauseAt!==undefined){
      const start=job.resumeTime??job.attempted,at=job.productionPauseAt,now=io.now();
      const elapsed=Number.isSafeInteger(at)&&at>=start&&at<=now?now-at:0;
      save({productionPauseAt:undefined,resumeTime:start+elapsed,productionWaitMs:(job.productionWaitMs??0)+elapsed});
    }
    if(job.retryAt && job.retryAt>io.now())return "backoff";
    let attached=false,submission;
    try{
      const url=binding(root);
      if(!url)return "unbound";
      if(job.topic && job.topic!==digest(url))throw Error("topic-changed");
      const special=job.kind==="commerce"?
        await (io.specialty??(await import("./commerce-teacher.mjs")).specialty)(job,root):
        job.kind==="scene-pair"?await (io.scenePair??(await import("./commerce-scene-review.mjs")).sceneQuestion)(job,root):null;
      if(!special&&webQuestionKey(loadCase(root,job.caseId))!==job.key)throw Error("local-job");
      const {prompt,ticket}=special??teacherRequest(root,job.caseId);
      if(job.ticket && job.ticket!==ticket)throw Error("local-job");
      if(special?special.done:pendingTeacherCases(root).has(job.caseId)){
        save({phase:"received",reason:null,...(special?{receipt:special.receipt}:{})});
        return "received";
      }
      if(job.phase==="ready" && modelBusy(root))return "busy";
      if(!recovering && job.attempted && io.now()-(job.resumeTime??job.attempted)>15*60_000)throw Error("timeout");
      return await io.withTab(async page=>{
        attached=true;
        if(io.withTab===withTab)markAnalysis(page,async(_page,timing)=>{
          guard();
          // A preempted delay is not evidence of a submission.
          if(timing.step==="submit")submission=timing;
          else save({timing:[...(job.timing??[]),timing].slice(-12)});
        });
        guard();
        // Home after a browser restart is recoverable once per question.
        // Never replace a chat. Re-read and verify on a separate worker pass.
        if(observed&&io.restoreTopic&&page.url()===origin+"/")return "waiting";
        if(io.restoreTopic && !job.draftProof && page.url()===origin+"/" && !job.restoreAttempted){
          save({restoreAttempted:true});
          await io.restoreTopic(page,url);
          return "restored";
        }
        const state=await io.inspect(page,url);
        if(!recovering&&job.connectionFailures)save({connectionFailures:0,retryAt:0,reason:null});
        guard();
        if(job.phase==="ready"){
          const last=jobs.find(j=>j.kind==="commerce"&&j.phase==="rejected"&&!j.format&&j.topic===digest(url)&&
            j.replyHash===digest(state.replyText??state.last)&&state.previous.includes(j.ticket));
          if(last)atomicWriteJson(path.join(dir,"questions",last.key+".json"),{...last,format:ballotShape(state.replyText??state.last)});
          if(job.attempted)throw Error("missing-receipt");
          if(!state.answer||state.generating||!state.last||state.last.includes(ticket)||state.previous.includes(ticket))
            throw Error("not-ready");
          const plan=jobMode(job);
          const proof=digest(JSON.stringify([job.key,url,ticket,prompt,state.count,state.previous,state.last]));
          if(job.draftProof&&proof!==job.draftProof)throw Error("draft-changed");
          await io.submit(page,url,prompt,state,mode=>{
            guard();
            if((io.submit===submit||mode)&&(!mode||Object.keys(plan).some(k=>mode[k]!==plan[k])))throw Error("mode-unavailable");
            save({phase:"waiting",connectionFailures:0,retryAt:0,reason:null,ticket,attempted:io.now(),topic:digest(url),
              ...(submission?{timing:[...(job.timing??[]),submission].slice(-12)}:{}),
              ...(mode?{mode:plan}:{}),baseline:digest(state.last),draftProof:undefined});
          },plan,{resumeDraft:job.draftProof===proof,guard,filled:()=>save({draftProof:proof})});
          if(signal?.aborted||modelBusy(root,120000))throw yieldNow;
          return "waiting";
        }
        if(!job.attempted || !job.ticket || !job.baseline)throw Error("missing-receipt");
        // Never issue a second send, including after a lost Enter acknowledgement.
        const sameQuestion=text=>text.replace(/\s/g,"")===prompt.replace(/\s/g,"");
        if(recovering&&(state.generating||!state.answer||!sameQuestion(state.previous)||digest(state.replyText??state.last)!==job.replyHash))
          throw Error("manual-interruption");
        if(state.generating || sameQuestion(state.last))return "waiting";
        if(!sameQuestion(state.previous) || !state.answer){
          if(digest(state.last)===job.baseline)return "waiting";
          throw Error("manual-interruption");
        }
        const hash=digest(state.replyText??state.last);
        if(job.replyHash!==hash){
          save({replyHash:hash,observed:io.now()});
          return "settling";
        }
        if(io.now()-job.observed<5000)return "settling";
        if(special){
          const text=state.replyText??state.last;
          let receipt;
          try{
            receipt=special.receive(text,{at:io.now(),topic:job.topic,attempted:job.attempted,
              observed:job.observed,...(job.mode?{mode:job.mode}:{}),timing:job.timing?.filter(t=>t.at<=job.attempted),reply:hash});
          }catch(error){
            if(job.kind!=="scene-pair"||error.message!=="invalid-reply")throw error;
            receipt=null;
          }
          if(receipt===null){
            // Only a stable choice-only ballot bearing this exact ticket can
            // be quarantined. Never dismiss unrelated text or platform notices.
            if(job.kind==="scene-pair"&&!(await import("./commerce-teacher.mjs")).malformedBallot(text,ticket))
              throw Error("invalid-reply");
            save({phase:"rejected",reason:"invalid-structure",finished:io.now(),format:ballotShape(text)});
            return "rejected";
          }
          save({phase:"received",reason:null,receipt});
          return "received";
        }
        let parsed;
        try{parsed=decodeReply(state.replyText??state.last,ticket);}
        catch{throw Error("invalid-reply");}
        const result=enqueue(root,job.caseId,parsed);
        if(result.state==="failed")throw Error("local-job");
        save({phase:"received",reason:null,receipt:result.id});
        return "received";
      });
    }catch(error){
      if(error===yieldNow){
        if(!signal?.aborted||interrupted(signal))recordYield(dir,job,io.now());
        return "yielded";
      }
      // Retry an absent transport only before the page callback starts. A send
      // whose acknowledgement is unknown must stay behind the manual hold.
      if (!attached && error.message==="browser-unavailable" &&
          ((!job.attempted && job.phase==="ready") || (job.attempted && job.phase==="waiting")) &&
          ((job.connectionFailures??0)<3||unsentPair(job)||job.kind==="commerce"&&!job.attempted&&job.phase==="ready")) {
        // Without a browser connection there was no page action. Do not automatically
        // recover a platform notice, uncertain submission, login failure or changed chat.
        const connectionFailures=Math.min(4,(job.connectionFailures??0)+1);
        save({connectionFailures,retryAt:io.now()+[60000,120000,180000,900000][connectionFailures-1],reason:error.message});
        return "backoff";
      }
      save({phase:"held",...(recovering?{checkedFormat:2}:{}),heldAt:io.now(),reason:known.has(error.message)?error.message:"unconfirmed"});
      return "held";
    }
  }finally{releaseBrowserProfileLease(lease);}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const cmd=process.argv[2]||"status";
  const pause=path.join(webDirectory(library),"pause");
  if(cmd==="restore"){
    const lease={leaseFile:path.join(webDirectory(library),"owner.json")};
    acquireBrowserProfileLease(lease);
    try{
      const url=binding(library);
      if(!url)throw Error("missing-binding");
      console.log(await withTab(page=>restoreTopic(page,url)));
    }finally{releaseBrowserProfileLease(lease);}
  }else if(cmd==="open"){
    const url=binding(library);
    if(!url)throw Error("missing-binding");
    if(fs.lstatSync(profile+"/SingletonLock",{throwIfNoEntry:false}))throw Error("browser-already-open");
    await delay(analysisDelay());
    execFileSync("/usr/bin/open",["-na","Google Chrome","--args","--user-data-dir="+profile,
      "--no-first-run","--no-default-browser-check","--remote-debugging-port=0","--remote-debugging-address=127.0.0.1",url]);
  }else if(cmd==="pause"){
    fs.mkdirSync(webDirectory(library),{recursive:true});
    fs.writeFileSync(pause,"pause");
  }else if(cmd==="resume"){
    const lease={leaseFile:path.join(webDirectory(library),"owner.json")};
    acquireBrowserProfileLease(lease);
    try{
      for(const job of webJobs(library).filter(j=>j.phase==="held")){
        atomicWriteJson(path.join(webDirectory(library),"questions",job.key+".json"),
          {...job,phase:job.attempted?"waiting":"ready",reason:null,connectionFailures:0,retryAt:0,...(job.attempted?{resumeTime:Date.now()}:{})});
      }
      fs.rmSync(pause,{force:true});
    }finally{releaseBrowserProfileLease(lease);}
  }else if(cmd!=="status")throw Error("Expected status, pause, resume, restore or open");
  console.log(JSON.stringify(webStatus(library)));
}
