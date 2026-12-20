import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { Page } from "playwright";
import { analysisDelay } from "./analysis-pace.js";

const run = promisify(execFile);
type Display = { shown: boolean; reason?: string };
type Options = { signal?: AbortSignal; pid?: number };
type Operations = {
  wait: (n: number, signal?: AbortSignal) => Promise<void>;
  activate: (page: Page, pid?: number) => Promise<boolean>;
};

async function browserPid(page: Page) {
  const session = await page.context().browser()?.newBrowserCDPSession();
  if (!session) return;
  try {
    const { processInfo } = await session.send("SystemInfo.getProcessInfo");
    return processInfo.find(p => p.type === "browser")?.id;
  } finally { await session.detach().catch(() => {}); }
}

const actions: Operations = {
  wait: async (n, signal) => {
    const start = performance.now();
    await delay(n, undefined, { signal });
    const remaining = Math.ceil(n - (performance.now() - start));
    if (remaining > 0) await delay(remaining, undefined, { signal });
  },
  activate: async (page, pid) => {
    if (process.platform !== "darwin") return true;
    const id = pid ?? await browserPid(page);
    if (!id || !Number.isSafeInteger(id) || id <= 1) return false;
    // Activate only the browser process that owns this session. Never address Chrome by name.
    const script = 'ObjC.import("AppKit");var app=$.NSRunningApplication.runningApplicationWithProcessIdentifier(' +
      id + ');app.unhide;app.activateWithOptions($.NSApplicationActivateIgnoringOtherApps);delay(0.4);app.active';
    const result = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { timeout: 5000 });
    return result.stdout.trim() === "true";
  },
};

// A hold forbids clicks, navigation and input. Surface the very same tab without
// calling the analysis guard again (that guard is what raised the hold).
export async function presentPage(page: Page, { signal, pid }: Options = {}, io = actions): Promise<Display> {
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([reveal(page, { signal: combined, pid }, io), new Promise<Display>(resolve => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ shown: false, reason: "focus-timeout" });
      }, 16000);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

async function reveal(page: Page, { signal, pid }: Options, io: Operations): Promise<Display> {
  const stale = { shown: false, reason: "page-changed" };
  try {
    const url = page.url();
    const current = () => !signal?.aborted && !page.isClosed() && page.url() === url;
    if (!current()) return stale;
    await io.wait(analysisDelay(), signal);
    if (!current()) return stale;
    const session = await page.context().newCDPSession(page);
    try {
      const { windowId, bounds } = await session.send("Browser.getWindowForTarget");
      if (!current()) return stale;
      if (bounds.windowState === "minimized") {
        await session.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
      }
    } finally { await session.detach().catch(() => {}); }
    if (!current()) return stale;
    await page.bringToFront();
    if (!current()) return stale;
    const active = await io.activate(page, pid);
    const focused = await page.evaluate(() => document.visibilityState === "visible" && document.hasFocus());
    return active && focused && current() ? { shown: true } : { shown: false, reason: "focus-unconfirmed" };
  } catch { return { shown: false, reason: "display-unavailable" }; }
}
