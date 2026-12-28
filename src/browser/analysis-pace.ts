import { randomInt } from "node:crypto";
import type { BrowserContext, Page } from "playwright";

type Timing={step:string;requested:number;elapsed:number;at:number};
type Before=(page:Page,timing:Timing)=>Promise<void>;
const analysis=new WeakMap<BrowserContext,Before|true>();
const waiting=new WeakSet<BrowserContext>();

export const analysisDelay=()=>randomInt(3000,5001);
export function markAnalysis(page:Page,before?:Before){
  analysis.set(page.context(),before??true);
  return () => analysis.delete(page.context());
}

// Tabs and popups from the same analytics session must share a single guard.
export async function waitForAnalysis(page:Page,step="readiness"){
  const context=page.context();
  if(waiting.has(context))throw Error("Concurrent analysis steps");
  waiting.add(context);
  try{
    const requested=analysisDelay(),start=performance.now();
    await page.waitForTimeout(requested);
    const remaining=requested-(performance.now()-start);
    if(remaining>0)await page.waitForTimeout(Math.ceil(remaining));
    const elapsed=Math.floor(performance.now()-start);
    if(elapsed<requested)throw Error("Analysis wait ended early");
    const before=analysis.get(context);
    if(typeof before==="function")await before(page,{step,requested,elapsed,at:Date.now()});
  }finally{waiting.delete(context)}
}

// The shop switch implementation is also used by publishing sessions.
export async function beforeShopStep(page:Page){
  if(analysis.has(page.context()))await waitForAnalysis(page,"shop-switch");
}
