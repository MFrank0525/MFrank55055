import fs from "node:fs";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {atomicWriteJson} from "../dist/src/utils/atomic-file.js";
import {chinaDay} from "../dist/src/autolist/shop-study-rules.js";
import {doudianHoldIn} from "../dist/src/browser/doudian-access-rules.js";

const minute=60000;
export class CompassDeferred extends Error {}
const filename=dir=>path.join(dir,"compass-retry.json");
export function compassRetry(dir){
  const file=filename(dir);
  if(fs.existsSync(file))return JSON.parse(fs.readFileSync(file,"utf8"));
}
export function clearCompassRetry(dir){
  fs.rmSync(filename(dir),{force:true});
}

// read() owns a complete, isolated visit. Its finally closes the browser
// before the clock starts. The worker lease covers the pause and both visits.
export async function visitCompass(state,signal,read,{dir,ready,now=Date.now,sleep=delay}){
  if(state.phase!=="compass")throw Error("invalid compass step");
  const file=filename(dir);
  signal.throwIfAborted();
  let retry=compassRetry(dir);
  if(!retry){
    try{return await read()}catch(error){
      if(!error.compass||doudianHoldIn(error.message)!=="doudian_rate_limited")throw error;
      const at=now();
      retry={code:state.code,started:state.started,at,next:Math.max(at+minute,error.retryAfter||0),
        source:error.source,trace:error.trace};
      atomicWriteJson(file,retry);
    }
  }
  // A new day's catalog can replace the old one for this same shop and round.
  if(retry.code!==state.code||retry.started!==state.started||!Number.isSafeInteger(retry.at)||
      !Number.isSafeInteger(retry.next)||retry.next<retry.at+minute)throw Error("invalid compass retry");
  if(retry.retryAt!==undefined)
    throw Object.assign(Error("compass_retry_interrupted"),{compassRetry:retry});
  signal.throwIfAborted();
  for(let remaining=retry.next-now();remaining>0;remaining=retry.next-now()){
    if(remaining>minute)throw new CompassDeferred();
    await sleep(remaining,undefined,{signal});
    signal.throwIfAborted();
  }
  if(chinaDay(state.at)!==chinaDay(now())||fs.existsSync(path.join(dir,"hold"))||
      !ready())throw new CompassDeferred();

  // Persist the attempt before opening Chrome. An unconfirmed visit after a
  // crash must never grant another automatic attempt.
  retry={...retry,retryAt:now()};
  atomicWriteJson(file,retry);
  let data;
  try{
    data=await read();
    if(data?.unavailable||data?.code!==state.code)throw Error("unconfirmed compass report");
  }catch(error){
    throw Object.assign(error,{compassRetry:retry});
  }
  clearCompassRetry(dir);
  return data;
}
