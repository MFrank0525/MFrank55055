import { assertDoudianWorkspace, watchDoudianAccess } from "./doudian-access-action.js";
import { presentPage } from "./present-platform-page.js";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { assertNoGptPlusWebUrl, installGptPlusQuotaGuard } from "../utils/gpt-plus-guard.js";
import { logInfo, logWarn } from "../utils/logger.js";
import { acquireBrowserProfileLease, releaseBrowserProfileLease } from "./profile-lease.js";
import { getFallbackUserDataDir, getUserDataDir } from "./session.js";

const REMOTE_DEBUGGING_PORTS = [9333, 9444, 9555, 9666];
const DEBUG_ENDPOINT_REQUEST_TIMEOUT_MS = 3000;
const CDP_CONNECT_TIMEOUT_MS = 10000;
const CDP_DISCONNECT_TIMEOUT_MS = 5000;
const DOUYIN_SHOP_URL = "https://fxg.jinritemai.com/ffa/g/spu-record";
let playwrightDialogRaceGuardInstalled = false;
const connectedAutomationBrowsers = new Set<Browser>();
const browserProfileLeaseFile = path.resolve("data", "auto-listing", "control", "doudian-browser-owner.json");
let browserProfileLeaseHeld = false;

const WORKSPACE_PAGE_SPECS = [
  { key: "shop", url: DOUYIN_SHOP_URL }
] as const;

export type WorkspacePageKey = (typeof WORKSPACE_PAGE_SPECS)[number]["key"];

function isNoDialogShowingRace(reason: unknown): boolean {
  const message = reason instanceof Error ? reason.message : String(reason);
  return /Protocol error \(Page\.handleJavaScriptDialog\): No dialog is showing/i.test(message);
}

export function installPlaywrightDialogRaceGuard(): void {
  if (playwrightDialogRaceGuardInstalled) {
    return;
  }
  playwrightDialogRaceGuardInstalled = true;
  process.on("unhandledRejection", (reason) => {
    if (isNoDialogShowingRace(reason)) {
      logWarn("ignored Playwright dialog race: Page.handleJavaScriptDialog reported no dialog is showing.");
      return;
    }
    throw reason instanceof Error ? reason : new Error(String(reason));
  });
}

function getBrowserCandidates(): string[] {
  const localAppData = process.env.LOCALAPPDATA || "";
  const programFiles = process.env.ProgramFiles || "";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "";

  const platformCandidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          path.join(process.env.HOME || "", "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
          path.join(process.env.HOME || "", "Applications", "Microsoft Edge.app", "Contents", "MacOS", "Microsoft Edge")
        ]
      : process.platform === "linux"
        ? ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"]
        : [
            path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
            path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
            path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
            path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
            path.join(localAppData, "ms-playwright", "chromium-1208", "chrome-win64", "chrome.exe")
          ];

  return [
    ...platformCandidates,
    chromium.executablePath()
  ];
}

export function resolveBrowserExecutable(): string {
  const found = getBrowserCandidates().find((candidate) => candidate && fs.existsSync(candidate));
  if (!found) {
    throw new Error("No Chrome/Edge executable found for remote debugging browser.");
  }
  return found;
}

const ps = process.platform === "darwin" ? "/bin/ps" : "ps";
const lsof = process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof";

// Do not match browser-profile-fallback, Chrome helpers, or a different port
// whose decimal representation happens to start with the same digits.
export function matchesBrowserOwner(command: string, userDataDir: string, port: number): boolean {
  const args = command.trim().split(/\s+(?=--)/).map(arg => arg.trim());
  const profiles = args.filter(x => x.startsWith("--user-data-dir="));
  const ports = args.filter(x => x.startsWith("--remote-debugging-port=")).map(x => x.split(/\s/)[0]);
  return profiles.length === 1 && profiles[0] === `--user-data-dir=${userDataDir}` &&
    ports.length === 1 && ports[0] === `--remote-debugging-port=${port}` &&
    args.filter(x => x.startsWith("--remote-debugging-address=")).length === 1 &&
    args.some(x => /^--remote-debugging-address=127\.0\.0\.1(?:\s|$)/.test(x)) && !args.some(x => x.startsWith("--type="));
}

function listenerPids(port: number): number[] {
  const result = spawnSync(lsof, ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"], {
    encoding: "utf8", timeout: 3000
  });
  if (result.status === 1 && !result.stdout && !result.stderr) return [];
  if (result.error || result.status !== 0 || !result.stdout) throw Error("browser-listener-check-unavailable");
  const pids = result.stdout.split(/\r?\n/).filter(s => /^p\d+$/.test(s)).map(s => Number(s.slice(1)));
  if (!pids.length || pids.some(pid => pid <= 1)) throw Error("browser-listener-unknown");
  return [...new Set(pids)];
}

function ownsBrowser(pid: number, userDataDir: string, port: number): boolean {
  const result = spawnSync(ps, ["-ww", "-p", String(pid), "-o", "command="], { encoding: "utf8", timeout: 3000 });
  if (result.error) throw Error("browser-owner-check-unavailable");
  if (result.status !== 0 || !matchesBrowserOwner(result.stdout, userDataDir, port)) return false;
  const name = spawnSync(ps, ["-ww", "-p", String(pid), "-o", "comm="], {encoding: "utf8", timeout: 3000});
  if (name.error) throw Error("browser-owner-check-unavailable");
  return name.status === 0 && /^(?:Google Chrome(?: for Testing)?|Microsoft Edge|chrome|chromium|chromium-browser)$/i
    .test(path.basename(name.stdout.trim()));
}

export function verifiedListener(userDataDir: string, port: number, argPort = port): number | undefined {
  const pids = listenerPids(port);
  return pids.length === 1 && ownsBrowser(pids[0], userDataDir, argPort) ? pids[0] : undefined;
}

async function canConnectOverCdp(userDataDir: string, port: number, pid: number): Promise<string | undefined> {
  if (verifiedListener(userDataDir, port) !== pid) throw Error("browser-owner-changed");
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      redirect: "manual", signal: AbortSignal.timeout(DEBUG_ENDPOINT_REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    // Only repeated transport timeouts qualify for browser retirement.
    if (error instanceof Error && error.name === "TimeoutError") return undefined;
    throw Error("browser-probe-unavailable");
  }
  if (response.ok) {
    const version = await response.json().catch(() => null) as { Browser?: string; webSocketDebuggerUrl?: string } | null;
    const address = version?.webSocketDebuggerUrl;
    const base = `ws://127.0.0.1:${port}`;
    if (address?.startsWith(base) && /^\/devtools\/browser\/[a-f0-9-]+$/i.test(address.slice(base.length)) &&
        /^(Chrome|HeadlessChrome|Edg)\//.test(version?.Browser || "")) return address;
  }
  throw Error("browser-invalid-endpoint");
}

function pause(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms));
}

// Recovery is allowed only for a repeatedly unresponsive, still-owned listener.
async function retireUnresponsiveBrowser(userDataDir: string, port: number, pid: number): Promise<void> {
  if (pid <= 1 || verifiedListener(userDataDir, port) !== pid) throw Error("browser-owner-changed");
  process.kill(pid, "SIGTERM");
  for (let attempt = 0; attempt < 20; attempt++) {
    await pause(250);
    if (!listenerPids(port).includes(pid)) return;
  }
  throw Error("browser-shutdown-timeout");
}

async function ensureRemoteBrowser(userDataDir: string, excludedPorts: Set<number>): Promise<number> {
  const executable = resolveBrowserExecutable();
  for (const port of REMOTE_DEBUGGING_PORTS) {
    if (excludedPorts.has(port) || listenerPids(port).length) continue;
    const child = spawn(executable, [
      `--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${userDataDir}`, "--no-first-run", "about:blank"
    ], { detached: true, stdio: "ignore", windowsHide: false });
    let failed = false;
    child.once("error", () => { failed = true; });
    child.unref();
    const start = Date.now();
    while (!failed && Date.now() - start < 25000) {
      await pause(500);
      const pid = verifiedListener(userDataDir, port);
      if (pid && await canConnectOverCdp(userDataDir, port, pid)) return port;
      if (child.exitCode !== null || child.signalCode !== null) break;
    }
    // Chrome may have handed off to an existing window. Never kill a process
    // group, attach to a foreign listener, or keep spawning blank tabs.
    throw Error("browser-start-not-verified");
  }
  throw Error("browser-no-free-port");
}

export async function attachOwnedBrowser(userDataDir: string, port: number, pid: number): Promise<Browser> {
  const address = await canConnectOverCdp(userDataDir, port, pid);
  if (!address) throw Error("browser-probe-timeout");
  if (verifiedListener(userDataDir, port) !== pid) throw Error("browser-owner-changed");
  const browser = await chromium.connectOverCDP(address, { timeout: CDP_CONNECT_TIMEOUT_MS });
  connectedAutomationBrowsers.add(browser);
  browser.once("disconnected", () => connectedAutomationBrowsers.delete(browser));
  if (verifiedListener(userDataDir, port) !== pid) throw Error("browser-owner-changed");
  return browser;
}

export function existingShopBrowser() {
  for (const userDataDir of [getUserDataDir(), getFallbackUserDataDir()]) {
    for (const port of REMOTE_DEBUGGING_PORTS) {
      const pid = verifiedListener(userDataDir, port);
      if (pid) return { userDataDir, port, pid };
    }
  }
  return undefined;
}

export async function reuseOrRetire<T>(actions: {
  attach: () => Promise<T>;
  probe: () => Promise<string | undefined>;
  stillOwned: () => boolean;
  retire: () => Promise<void>;
  wait: (ms: number) => Promise<void>;
}): Promise<T | undefined> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await actions.attach();
    } catch (error) {
      if (!actions.stillOwned()) throw error;
      if (attempt === 0) await actions.wait(1200);
    }
  }
  if (await actions.probe()) throw Error("browser-responsive-cdp-attach-failed");
  await actions.wait(1500);
  if (await actions.probe()) return actions.attach();
  if (!actions.stillOwned()) throw Error("browser-owner-changed");
  await actions.retire();
  return undefined;
}

async function connectBrowserWithRecovery(userDataDir: string): Promise<Browser> {
  const prior = existingShopBrowser();
  const excluded = new Set<number>();
  if (prior) {
    const { port, pid } = prior;
    userDataDir = prior.userDataDir;
    const browser = await reuseOrRetire({
      attach: () => attachOwnedBrowser(userDataDir, port, pid),
      probe: () => canConnectOverCdp(userDataDir, port, pid),
      stillOwned: () => verifiedListener(userDataDir, port) === pid,
      retire: () => retireUnresponsiveBrowser(userDataDir, port, pid),
      wait: pause
    });
    if (browser) return browser;
    excluded.add(port);
  }
  const port = await ensureRemoteBrowser(userDataDir, excluded);
  const pid = verifiedListener(userDataDir, port);
  if (!pid) throw Error("browser-start-not-verified");
  return attachOwnedBrowser(userDataDir, port, pid);
}

function pageMatchesWorkspace(page: Page, key: WorkspacePageKey): boolean {
  try { return key === "shop" && new URL(page.url()).origin === "https://fxg.jinritemai.com"; }
  catch { return false; }
}

async function ensureWorkspacePages(context: BrowserContext, beforeNavigation?: (page: Page) => Promise<void>): Promise<void> {
  for (const spec of WORKSPACE_PAGE_SPECS) {
    assertNoGptPlusWebUrl(spec.url, `workspace page ${spec.key}`);
    const existing = context.pages().find((item) => !item.isClosed() && pageMatchesWorkspace(item, spec.key));
    if (existing) {
      continue;
    }
    const page = await context.newPage();
    await beforeNavigation?.(page);
    await page.goto(spec.url, { waitUntil: "domcontentloaded" }).catch(() => {});
    await page.waitForTimeout(800).catch(() => {});
  }
}

export async function getWorkspacePage(
  context: BrowserContext, key: WorkspacePageKey, beforeNavigation?: (page: Page) => Promise<void>
): Promise<Page> {
  const existing = context.pages().find((item) => !item.isClosed() && pageMatchesWorkspace(item, key));
  if (existing) {
    return existing;
  }

  const spec = WORKSPACE_PAGE_SPECS.find((item) => item.key === key);
  if (!spec) {
    throw new Error(`Workspace page spec not found: ${key}`);
  }

  assertNoGptPlusWebUrl(spec.url, `workspace page ${key}`);
  const page = await context.newPage();
  await beforeNavigation?.(page);
  await page.goto(spec.url, { waitUntil: "domcontentloaded" }).catch(() => {});
  await page.waitForTimeout(800).catch(() => {});
  return page;
}

async function presentAccessPrompt(page: Page): Promise<void> {
  const result = await presentPage(page);
  if (!result.shown) logWarn("Doudian prompt could not be confirmed in the foreground. Check the original browser window.");
}

export async function launchPersistentBrowser(beforeNavigation?: (page: Page) => Promise<void>): Promise<BrowserContext> {
  installPlaywrightDialogRaceGuard();
  if (!browserProfileLeaseHeld) {
    acquireBrowserProfileLease({ leaseFile: browserProfileLeaseFile });
    browserProfileLeaseHeld = true;
  }
  try {
    const browser = await connectBrowserWithRecovery(getUserDataDir());
    const existingContext = browser.contexts()[0];
    if (existingContext) {
      watchDoudianAccess(existingContext, presentAccessPrompt);
      await assertDoudianWorkspace(existingContext);
      await installGptPlusQuotaGuard(existingContext);
      await ensureWorkspacePages(existingContext, beforeNavigation);
      await assertDoudianWorkspace(existingContext);
      return existingContext;
    }
    const context = await browser.newContext();
    watchDoudianAccess(context, presentAccessPrompt);
    await installGptPlusQuotaGuard(context);
    await ensureWorkspacePages(context, beforeNavigation);
    await assertDoudianWorkspace(context);
    return context;
  } catch (error) {
    await disconnectAutomationBrowserConnections();
    throw error;
  }
}

export async function openSearchPage(context: BrowserContext, keyword: string): Promise<Page> {
  const page = context.pages().find((item) => !item.isClosed()) || (await context.newPage());
  const url = `https://www.douyin.com/search/${encodeURIComponent(keyword)}?type=general`;
  assertNoGptPlusWebUrl(url, "Douyin search page");
  logInfo(`opening ${url}`);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(5000);
  return page;
}

export async function openSuggestionPage(context: BrowserContext): Promise<Page> {
  const page = context.pages().find((item) => !item.isClosed()) || (await context.newPage());
  const url = "https://www.douyin.com/jingxuan";
  assertNoGptPlusWebUrl(url, "Douyin suggestion page");
  logInfo(`opening ${url}`);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  return page;
}

export async function waitForManualInterventionIfNeeded(page: Page): Promise<void> {
  const text = await page.textContent("body");
  if (/(\u9A8C\u8BC1\u7801|\u5B89\u5168\u9A8C\u8BC1|\u62D6\u52A8\u9A8C\u8BC1|\u6ED1\u5757\u9A8C\u8BC1)/.test(text || "")) {
    logWarn("login or verification detected; complete it in the browser, then press Enter in terminal to continue.");
    process.stdin.resume();
    await new Promise<void>((resolve) => {
      process.stdin.once("data", () => resolve());
    });
  }
}

export async function closeBrowser(_context: BrowserContext): Promise<void> {
  try {
    await _context.browser()?.close();
  } catch {
    // Keep the reusable Chrome instance alive even if CDP disconnect close throws.
  }
}

export async function disconnectAutomationBrowserConnections(): Promise<void> {
  const browsers = [...connectedAutomationBrowsers];
  connectedAutomationBrowsers.clear();
  try {
    await Promise.all(browsers.map(async (browser) => {
      let timeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          browser.close().catch(() => {}),
          new Promise<void>((resolve) => {
            timeout = setTimeout(resolve, CDP_DISCONNECT_TIMEOUT_MS);
          })
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    }));
  } finally {
    if (browserProfileLeaseHeld) {
      releaseBrowserProfileLease({ leaseFile: browserProfileLeaseFile });
      browserProfileLeaseHeld = false;
    }
  }
}
