import { randomInt } from "node:crypto";
import type { Page } from "playwright";

export const analysisDelay=()=>randomInt(3000,5001);
export async function waitForAnalysis(page:Page){
  await page.waitForTimeout(analysisDelay());
}

// Shared shop switch code also serves foreground publishing. Only opt in analysis tabs.
const analysis=new WeakSet<Page>();
export function markAnalysis(page:Page){analysis.add(page)}
export async function beforeShopStep(page:Page){
  if(analysis.has(page))await waitForAnalysis(page);
}
