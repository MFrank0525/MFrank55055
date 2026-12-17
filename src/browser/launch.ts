import { assertDoudianWorkspace, watchDoudianAccess } from "./doudian-access-action.js";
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
let activeRemoteDebuggingPort = REMOTE_DEBUGGING_PORTS[0];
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

async function isDebugEndpointReady(port = activeRemoteDebuggingPort): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(DEBUG_ENDPOINT_REQUEST_TIMEOUT_MS)
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForDebugEndpoint(port = activeRemoteDebuggingPort, timeoutMs = 25000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await isDebugEndpointReady(port)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Remote debugging browser did not become ready in time.");
}

function isExpectedRemoteBrowserProcessRunning(userDataDir: string, port: number): boolean {
  if (process.platform === "win32") {
    return false;
  }
  const listenerResult = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"], { encoding: "utf8" });
  if (listenerResult.status !== 0 || !listenerResult.stdout) {
    return false;
  }
  const listenerPids = listenerResult.stdout
    .split(/\r?\n/)
    .filter((line) => /^p\d+$/.test(line))
    .map((line) => Number(line.slice(1)))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
  if (!listenerPids.length) {
    return false;
  }
  const userDataArg = normalizeUserDataDirArg(userDataDir);
  const portArg = `--remote-debugging-port=${port}`;
  return listenerPids.every((pid) => {
    const processResult = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
    const command = processResult.status === 0 ? processResult.stdout.trim() : "";
    return command.includes(userDataArg) && command.includes(portArg) && !command.includes(" --type=");
  });
}

async function canConnectOverCdp(userDataDir: string, port = activeRemoteDebuggingPort): Promise<boolean> {
  if (!isExpectedRemoteBrowserProcessRunning(userDataDir, port)) {
    return false;
  }
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(DEBUG_ENDPOINT_REQUEST_TIMEOUT_MS)
    });
    if (!response.ok) {
      return false;
    }
    const version = (await response.json().catch(() => undefined)) as { webSocketDebuggerUrl?: string; Browser?: string } | undefined;
    return Boolean(version?.webSocketDebuggerUrl && String(version.Browser || "").toLowerCase().includes("chrome"));
  } catch {
    return false;
  }
}

function normalizeUserDataDirArg(userDataDir: string): string {
  return `--user-data-dir=${userDataDir}`;
}

function killRemoteDebuggingBrowserProcesses(userDataDir: string, port?: number): number[] {
  if (process.platform === "win32") {
    return [];
  }
  const result = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  if (result.status !== 0 || !result.stdout) {
    return [];
  }
  const userDataArg = normalizeUserDataDirArg(userDataDir);
  const portArg = port ? `--remote-debugging-port=${port}` : "--remote-debugging-port=";
  const killed: number[] = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!match) {
      continue;
    }
    const pid = Number(match[1]);
    const command = match[2];
    if (!Number.isInteger(pid) || pid <= 0 || !command.includes(userDataArg) || !command.includes(portArg)) {
      continue;
    }
    try {
      process.kill(pid, "SIGTERM");
      killed.push(pid);
    } catch {
      // Process may have already exited.
    }
  }
  return killed;
}

async function waitForDebugEndpointClosed(port: number, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!(await isDebugEndpointReady(port))) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function ensureRemoteBrowser(userDataDir: string, excludedPorts = new Set<number>()): Promise<void> {
  for (const port of REMOTE_DEBUGGING_PORTS) {
    if (excludedPorts.has(port)) {
      continue;
    }
    const endpointReady = await isDebugEndpointReady(port);
    const cdpUsable = await canConnectOverCdp(userDataDir, port);
    if (cdpUsable) {
      activeRemoteDebuggingPort = port;
      return;
    }
    if (endpointReady && !isExpectedRemoteBrowserProcessRunning(userDataDir, port)) {
      const relocated = killRemoteDebuggingBrowserProcesses(userDataDir, port);
      if (relocated.length) {
        logWarn(`terminated this profile's browser on shared port ${port} before relocating: ${relocated.join(", ")}`);
      }
      logWarn(`remote debugging port ${port} is occupied by another browser profile; skipping`);
      continue;
    }
    if (endpointReady) {
      logWarn(`remote debugging endpoint on port ${port} belongs to this profile but is not Playwright-compatible; trying another port`);
      const killed = killRemoteDebuggingBrowserProcesses(userDataDir, port);
      if (killed.length) {
        logWarn(`terminated stale remote debugging browser process(es) on port ${port}: ${killed.join(", ")}`);
        await waitForDebugEndpointClosed(port);
      }
    }
  }

  const executable = resolveBrowserExecutable();
  let lastError: Error | null = null;
  for (const port of REMOTE_DEBUGGING_PORTS) {
    if (excludedPorts.has(port)) {
      continue;
    }
    if (await isDebugEndpointReady(port)) {
      logWarn(`remote debugging port ${port} is already occupied by an incompatible browser; skipping launch on this port`);
      continue;
    }
    const stale = killRemoteDebuggingBrowserProcesses(userDataDir, port);
    if (stale.length) {
      logWarn(`cleared stale remote debugging browser process(es) before launch on port ${port}: ${stale.join(", ")}`);
      await waitForDebugEndpointClosed(port);
    }
    logInfo(`starting reusable browser: ${executable}`);
    const child = spawn(
      executable,
      [
        `--remote-debugging-port=${port}`,
        "--remote-debugging-address=127.0.0.1",
        `--user-data-dir=${userDataDir}`,
        "--no-first-run",
        "--disable-blink-features=AutomationControlled",
        "about:blank"
      ],
      {
        detached: true,
        stdio: "ignore",
        windowsHide: false
      }
    );
    child.unref();
    try {
      await waitForDebugEndpoint(port);
      activeRemoteDebuggingPort = port;
      return;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      try {
        process.kill(child.pid || 0, "SIGTERM");
      } catch {
        // Child may have already exited.
      }
      const killed = killRemoteDebuggingBrowserProcesses(userDataDir, port);
      if (killed.length) {
        logWarn(`cleaned failed remote debugging browser process(es) on port ${port}: ${killed.join(", ")}`);
        await waitForDebugEndpointClosed(port);
      }
    }
  }
  throw lastError || new Error("Remote debugging browser did not become ready in time.");
}

async function connectBrowser(): Promise<Browser> {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${activeRemoteDebuggingPort}`, {
    timeout: CDP_CONNECT_TIMEOUT_MS
  });
  connectedAutomationBrowsers.add(browser);
  browser.once("disconnected", () => connectedAutomationBrowsers.delete(browser));
  return browser;
}

async function connectBrowserWithRecovery(userDataDir: string): Promise<Browser> {
  for (const port of REMOTE_DEBUGGING_PORTS) {
    if (!isExpectedRemoteBrowserProcessRunning(userDataDir, port)) {
      if (await isDebugEndpointReady(port)) {
        const relocated = killRemoteDebuggingBrowserProcesses(userDataDir, port);
        if (relocated.length) {
          logWarn(`terminated this profile's browser on shared port ${port} before relocating: ${relocated.join(", ")}`);
        }
        logWarn(`remote debugging port ${port} is occupied by another browser profile; skipping`);
      }
      continue;
    }
    activeRemoteDebuggingPort = port;
    try {
      return await connectBrowser();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logWarn(`remote debugging browser on port ${port} failed real Playwright connection: ${message}`);
      const killed = killRemoteDebuggingBrowserProcesses(userDataDir, port);
      if (killed.length) {
        logWarn(`terminated stale remote debugging browser process(es) on port ${port}: ${killed.join(", ")}`);
        await waitForDebugEndpointClosed(port);
      }
    }
  }
  await ensureRemoteBrowser(userDataDir);
  try {
    return await connectBrowser();
  } catch (error) {
    const failedPort = activeRemoteDebuggingPort;
    const message = error instanceof Error ? error.message : String(error);
    logWarn(`remote debugging browser connection failed on port ${failedPort}; restarting browser before retry: ${message}`);
    const killed = killRemoteDebuggingBrowserProcesses(userDataDir, activeRemoteDebuggingPort);
    if (killed.length) {
      logWarn(`terminated stale remote debugging browser process(es) on port ${failedPort}: ${killed.join(", ")}`);
      await waitForDebugEndpointClosed(activeRemoteDebuggingPort);
    }
    await ensureRemoteBrowser(userDataDir, new Set([failedPort]));
    return connectBrowser();
  }
}

function pageMatchesWorkspace(page: Page, key: WorkspacePageKey): boolean {
  const url = page.url();
  if (key === "shop") {
    return url.includes("fxg.jinritemai.com");
  }
  return false;
}

async function ensureWorkspacePages(context: BrowserContext): Promise<void> {
  for (const spec of WORKSPACE_PAGE_SPECS) {
    assertNoGptPlusWebUrl(spec.url, `workspace page ${spec.key}`);
    const existing = context.pages().find((item) => !item.isClosed() && pageMatchesWorkspace(item, spec.key));
    if (existing) {
      continue;
    }
    const page = await context.newPage();
    await page.goto(spec.url, { waitUntil: "domcontentloaded" }).catch(() => {});
    await page.waitForTimeout(800).catch(() => {});
  }
}

export async function getWorkspacePage(context: BrowserContext, key: WorkspacePageKey): Promise<Page> {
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
  await page.goto(spec.url, { waitUntil: "domcontentloaded" }).catch(() => {});
  await page.waitForTimeout(800).catch(() => {});
  return page;
}

export async function launchPersistentBrowser(): Promise<BrowserContext> {
  installPlaywrightDialogRaceGuard();
  if (!browserProfileLeaseHeld) {
    acquireBrowserProfileLease({ leaseFile: browserProfileLeaseFile });
    browserProfileLeaseHeld = true;
  }
  try {
    let browser: Browser;
    try {
      browser = await connectBrowserWithRecovery(getUserDataDir());
    } catch (error) {
      logWarn(`primary browser profile failed, retrying fallback profile: ${(error as Error).message}`);
      browser = await connectBrowserWithRecovery(getFallbackUserDataDir());
    }

    const existingContext = browser.contexts()[0];
    if (existingContext) {
      watchDoudianAccess(existingContext);
      await assertDoudianWorkspace(existingContext);
      await installGptPlusQuotaGuard(existingContext);
      await ensureWorkspacePages(existingContext);
      await assertDoudianWorkspace(existingContext);
      return existingContext;
    }
    const context = await browser.newContext();
    watchDoudianAccess(context);
    await installGptPlusQuotaGuard(context);
    await ensureWorkspacePages(context);
    await assertDoudianWorkspace(context);
    return context;
  } catch (error) {
    releaseBrowserProfileLease({ leaseFile: browserProfileLeaseFile });
    browserProfileLeaseHeld = false;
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
