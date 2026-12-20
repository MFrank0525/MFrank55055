import { beforeShopStep } from "./analysis-pace.js";
import type { BrowserContext, Page } from "playwright";
import { doudianHoldMessage, visibleDoudianHold, type AccessHold } from "./doudian-access-rules.js";

// A transient notice may vanish while an action is waiting. Keep the stop
// decision for this connection, including popups and newly opened shop tabs.
interface AccessSignal {
  code?: AccessHold;
  compass?: boolean;
  source?: "http-429" | "visible-element" | "unconfirmed-element" | "page-text" | "notice";
}
const holds = new WeakMap<BrowserContext, AccessSignal>();
export const doudianEvidence=(context:BrowserContext)=>holds.get(context);
const watched = new WeakSet<BrowserContext>();
type Presenter = (page: Page) => Promise<unknown>;
// Only the owned production browser opts in. Do not attach Playwright objects
// to access evidence, which is also used by offline checks and learning.
const presenters = new WeakMap<BrowserContext, Presenter>();
const blockedPages = new WeakMap<BrowserContext, Page>();
const displayed = new WeakMap<BrowserContext, Promise<void>>();
const loginDisplayed = new WeakMap<BrowserContext, Promise<void>>();

const onCompass = (url: string) => url.startsWith("https://compass.jinritemai.com/");

function isShopUrl(url: string): boolean {
  return /^https:\/\/(?:[\w-]+\.)*jinritemai\.com(?:[/:]|$)/i.test(url);
}

async function showOnce(page: Page, pending: WeakMap<BrowserContext, Promise<void>>): Promise<void> {
  const context = page.context();
  const present = presenters.get(context);
  if (!present || page.isClosed() || !isShopUrl(page.url())) return;
  if (!pending.has(context)) {
    pending.set(context, Promise.resolve().then(() => present(page)).then(() => {}, () => {}));
  }
  await pending.get(context);
}

export async function presentDoudianLogin(page: Page): Promise<void> {
  await checkHold(page.context());
  await showOnce(page, loginDisplayed);
  await checkHold(page.context());
}

async function checkHold(context: BrowserContext): Promise<void> {
  const code = holds.get(context)?.code;
  if (!code) return;
  const target = blockedPages.get(context);
  if (target) await showOnce(target, displayed);
  throw new Error(doudianHoldMessage(code));
}

export function watchDoudianAccess(context: BrowserContext, present?: Presenter): void {
  if (present) presenters.set(context, present);
  if (watched.has(context)) return;
  watched.add(context);
  context.on("response", response => {
    if (response.status() === 429 && isShopUrl(response.url())
        && ["document", "fetch", "xhr"].includes(response.request().resourceType())) {
      // A later Compass response cannot turn a verification or a seller hold into a retry.
      const compass=onCompass(response.url());
      if(compass&&holds.has(context))return;
      if (!holds.has(context) || holds.get(context)?.compass) {
        blockedPages.delete(context);
        // Requests owned by service workers may have no frame. Never guess a
        // different tab just because the error was observed on that tab.
        try { blockedPages.set(context, response.frame().page()); } catch {}
      }
      holds.set(context, {code:"doudian_rate_limited",source:"http-429",compass});
    }
  });
}

// Read-only view for the manual recovery window. The automated guard below stays latched.
export async function observeDoudianAccess(page: Page): Promise<AccessSignal> {
  const snapshot = await page.evaluate(() => {
    const markers = Array.from(document.querySelectorAll<HTMLElement>(
      'iframe[src*="captcha" i], iframe[title*="安全验证"], #captcha_container, #captcha-verify-image'
    )).filter(node => {
      const style = getComputedStyle(node);
      return style.visibility !== "hidden" && style.opacity !== "0" && node.getClientRects().length > 0;
    });
    const visible = markers.some(node=>{
      const r=node.getBoundingClientRect();
      if(r.width<2||r.height<2||r.bottom<=0||r.right<=0||r.left>=innerWidth||r.top>=innerHeight)return false;
      for(let e:HTMLElement|null=node;e;e=e.parentElement){
        if(getComputedStyle(e).opacity==="0"||getComputedStyle(e).visibility==="hidden")return false;
      }
      return true;
    });
    const body = document.body?.innerText || "";
    // Large forms contain help links and product text. Inspect banners and
    // dialogs there, as well as unambiguous prompt lines on challenge pages.
    const notices = Array.from(document.querySelectorAll<HTMLElement>(
      '[role="alert"],[role="dialog"],[aria-modal="true"],[class*="toast"],[class*="message-notice"],[class*="captcha"]'
    )).filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== "hidden")
      .map(node => node.innerText);
    return { marker:markers.length>0,visible,body,notice:notices.join("\n") };
  });
  const notice=visibleDoudianHold(snapshot.notice),text=visibleDoudianHold(snapshot.body);
  if(notice==="doudian_rate_limited"||text==="doudian_rate_limited")
    return {code:"doudian_rate_limited",source:notice==="doudian_rate_limited"?"notice":"page-text"};
  if(snapshot.visible)return {code:"doudian_verification_required",source:"visible-element"};
  if(notice||text)return {code:notice||text,source:notice?"notice":"page-text"};
  return snapshot.marker?{code:"doudian_verification_required",source:"unconfirmed-element"}:{};
}

export async function assertDoudianAccess(page: Page): Promise<void> {
  const context=page.context();
  await checkHold(context);
  const signal=await observeDoudianAccess(page);
  if(signal.code&&!holds.has(context)){
    holds.set(context,{...signal,compass:onCompass(page.url())});
    blockedPages.set(context,page);
  }
  await checkHold(context);
}

export async function assertDoudianWorkspace(context: BrowserContext): Promise<void> {
  await checkHold(context);
  for (const page of context.pages()) {
    if (!page.isClosed() && isShopUrl(page.url())) await assertDoudianAccess(page);
  }
}

export async function pressDoudianEscape(page: Page): Promise<void> {
  await assertDoudianAccess(page);
  await beforeShopStep(page);
  await page.keyboard.press("Escape").catch(() => {});
}
