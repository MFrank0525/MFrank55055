import {chinaDay,week,detailMatches} from "../dist/src/autolist/shop-study-rules.js";

// A missing report is not a zero. It can only suspend attribution after
// matching the shop, date range, and product-card query on the original page.
export const retryDelay=15*60000;
export function pendingReport(catalog,at,reason){
  if(!catalog?.shop||!catalog.rows.length||chinaDay(catalog.at)!==chinaDay(at)||
      !["missing-orders","unconfirmed-card"].includes(reason))throw Error("Invalid report deferral");
  return {at,shop:catalog.shop,code:catalog.code,catalogAt:catalog.at,...week(at),unavailable:reason};
}
export function isPending(catalog,record){
  return !!record&&record.shop===catalog.shop&&record.code===catalog.code&&record.catalogAt===catalog.at&&
    record.from===week(catalog.at).from&&record.to===week(catalog.at).to&&
    ["missing-orders","unconfirmed-card"].includes(record.unavailable);
}
export function planRecheck(state,report,now){
  if(state.phase!=="learn"||report.code!==state.code||chinaDay(report.at)!==chinaDay(state.at))
    throw Error("Mismatched report retry");
  const {recheck,...next}=state;
  // A second unavailable response will be revisited in the next ordered round.
  if(recheck||!report.unavailable&&!report.gaps?.length)return next;
  return {...next,recheck:now+retryDelay};
}
export function visitFor(state,now){
  return state.phase==="learn"&&Number.isSafeInteger(state.recheck)&&now>=state.recheck&&
    chinaDay(state.at)===chinaDay(now)?{...state,phase:"compass"}:state;
}
export async function channelCheckpoint(key,prior,read,now=Date.now()){
  const same=detailMatches(key,prior);
  if(same&&prior.metrics&&!prior.unavailable)return prior;
  if(same&&(!prior.unavailable||prior.metrics||![1,2].includes(prior.attempts)||!Number.isSafeInteger(prior.next)))
    throw Error("Unverified channel checkpoint");
  if(same&&prior.unavailable&&(prior.attempts>=2||now<prior.next))return prior;
  // No catch-all: authentication, throttle, identity, date, total and abort
  // errors must propagate to the platform guard or the ordered retry.
  const result=await read();
  if(result?.metrics)return {...key,metrics:result.metrics};
  if(!["missing-tab","no-breakdown"].includes(result?.unavailable))throw Error("Invalid channel result");
  return {...key,unavailable:result.unavailable,at:now,next:now+retryDelay,attempts:same?prior.attempts+1:1};
}
export function nextFailure(previous,state,at){
  const repeated=previous?.code===state.code&&previous.kind===state.phase&&previous.catalogAt===state.at;
  const attempts=repeated?Math.min(99,(previous.attempts??1)+1):1;
  return {attempts,catalogAt:state.at,first:repeated?(previous.first??previous.at):at,
    next:at+retryDelay*Math.min(4,2**Math.floor((attempts-1)/3))};
}
