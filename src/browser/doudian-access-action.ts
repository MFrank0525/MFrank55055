import { beforeShopStep } from "./analysis-pace.js";
import type { BrowserContext, Page } from "playwright";
import { doudianHoldMessage, visibleDoudianHold, type AccessHold } from "./doudian-access-rules.js";

// A transient notice may vanish while an action is waiting. Keep the stop
// decision for this connection, including popups and newly opened shop tabs.
const holds = new WeakMap<BrowserContext, AccessHold>();
const watched = new WeakSet<BrowserContext>();

function isShopUrl(url: string): boolean {
  return /^https:\/\/(?:[\w-]+\.)*jinritemai\.com(?:[/:]|$)/i.test(url);
}

function checkHold(context: BrowserContext): void {
  const code = holds.get(context);
  if (code) throw new Error(doudianHoldMessage(code));
}

export function watchDoudianAccess(context: BrowserContext): void {
  if (watched.has(context)) return;
  watched.add(context);
  context.on("response", response => {
    if (response.status() === 429 && isShopUrl(response.url())
        && ["document", "fetch", "xhr"].includes(response.request().resourceType())) {
      holds.set(context, "doudian_rate_limited");
    }
  });
}

export async function assertDoudianAccess(page: Page): Promise<void> {
  const context = page.context();
  checkHold(context);
  const snapshot = await page.evaluate(() => {
    const challenge = Array.from(document.querySelectorAll<HTMLElement>(
      'iframe[src*="captcha" i], iframe[title*="安全验证"], #captcha_container, #captcha-verify-image'
    )).some(node => {
      const style = getComputedStyle(node);
      return style.visibility !== "hidden" && style.opacity !== "0" && node.getClientRects().length > 0;
    });
    const body = document.body?.innerText || "";
    // Large forms contain help links and product text. Inspect banners and
    // dialogs there, as well as unambiguous prompt lines on challenge pages.
    const notices = Array.from(document.querySelectorAll<HTMLElement>(
      '[role="alert"],[role="dialog"],[aria-modal="true"],[class*="toast"],[class*="message-notice"],[class*="captcha"]'
    )).filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== "hidden")
      .map(node => node.innerText);
    return { challenge, text: [body, ...notices].join("\n") };
  });
  const code = snapshot.challenge ? "doudian_verification_required" : visibleDoudianHold(snapshot.text);
  if (code) holds.set(context, code);
  checkHold(context);
}

export async function assertDoudianWorkspace(context: BrowserContext): Promise<void> {
  checkHold(context);
  for (const page of context.pages()) {
    if (!page.isClosed() && isShopUrl(page.url())) await assertDoudianAccess(page);
  }
}

export async function pressDoudianEscape(page: Page): Promise<void> {
  await assertDoudianAccess(page);
  await beforeShopStep(page);
  await page.keyboard.press("Escape").catch(() => {});
}
