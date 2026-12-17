import { assertDoudianAccess } from "../../browser/doudian-access-action.js";
import fs from "node:fs";
import path from "node:path";
import type { Dialog, Locator, Page } from "playwright";
import { launchPersistentBrowser } from "../../browser/launch.js";

export class PublishCreatePageReopenRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublishCreatePageReopenRequiredError";
  }
}

export function normalizeMatchText(value: string): string {
  return value.replace(/\s+/g, "").trim().toLowerCase();
}

export function normalizeSpuMatchText(value: string): string {
  return normalizeMatchText(value).replace(/械[住注]准/g, "械注准");
}

export function isNavigationContextDestroyedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Execution context was destroyed|Cannot find context|Most likely because of a navigation/i.test(message);
}

// Playwright waits for visibility, stability and pointer access. A timeout
// can occur after dispatch, so never replay a click via element.click().
export async function clickLocatorWithTransientUiRecovery(
  locator: Locator,
  timeoutMs = 3000
): Promise<"playwright"> {
  const page = locator.page();
  await assertDoudianAccess(page);
  try {
    await locator.click({ timeout: timeoutMs });
    return "playwright";
  } catch (error) {
    if (!page.isClosed()) await assertDoudianAccess(page);
    throw error;
  }
}

const safeDialogHandlers = new WeakMap<Page, (dialog: Dialog) => void>();

export function attachSafeDialogHandler(page: Page): void {
  if (safeDialogHandlers.has(page)) return;
  const handler = (dialog: Dialog): void => {
    dialog.dismiss().catch(() => {});
  };
  safeDialogHandlers.set(page, handler);
  page.on("dialog", handler);
}

export function suspendSafeDialogHandler(page: Page): () => void {
  const handler = safeDialogHandlers.get(page);
  if (!handler) return () => {};
  page.off("dialog", handler);
  let restored = false;
  return () => {
    if (restored || page.isClosed()) return;
    restored = true;
    page.on("dialog", handler);
  };
}

export async function fillAndCommitLocator(
  locator: Locator,
  value: string,
  commitKey: "Tab" | "Enter" = "Tab"
): Promise<string> {
  const expected = value.trim();
  await clickLocatorWithTransientUiRecovery(locator);
  await assertDoudianAccess(locator.page());
  await locator.fill(value);
  await assertDoudianAccess(locator.page());
  await locator.press(commitKey);
  const readBack = (await locator.inputValue()).trim();
  if (readBack !== expected) {
    throw new Error(`Publish input readback mismatch: expected=${expected}; actual=${readBack}`);
  }
  return readBack;
}

export async function gotoWithTolerance(page: Page, url: string, waitMs = 3500): Promise<void> {
  await assertDoudianAccess(page);
  try {
    await page.goto(url, { waitUntil: "domcontentloaded" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/ERR_ABORTED/i.test(message)) {
      throw error;
    }
  }
  await page.waitForTimeout(waitMs);
  await assertDoudianAccess(page);
}

export async function savePageScreenshot(page: Page, runtimeDir: string, fileName: string): Promise<string> {
  if (page.isClosed()) {
    return "";
  }
  const screenshotDir = path.join(runtimeDir, "screenshots");
  fs.mkdirSync(screenshotDir, { recursive: true });
  const screenshotFile = path.join(screenshotDir, fileName);
  try {
    await page.screenshot({ path: screenshotFile, fullPage: false, timeout: 5000 });
    return screenshotFile;
  } catch {
    return "";
  }
}

export async function closeExtraPages(
  context: Awaited<ReturnType<typeof launchPersistentBrowser>>,
  keepPages: Page[]
): Promise<void> {
  const keep = new Set(keepPages.filter((page) => !page.isClosed()));
  for (const page of context.pages()) {
    if (keep.has(page) || page.isClosed()) {
      continue;
    }
    await page.close().catch(() => {});
  }
}

export async function closeCreatePagesExcept(
  context: Awaited<ReturnType<typeof launchPersistentBrowser>>,
  keepPages: Page[] = []
): Promise<void> {
  const keep = new Set(keepPages.filter((page) => !page.isClosed()));
  for (const page of context.pages()) {
    if (keep.has(page) || page.isClosed()) {
      continue;
    }
    if (page.url().includes("/ffa/g/create")) {
      await page.close().catch(() => {});
    }
  }
}

export function findOpenCreatePage(
  context: Awaited<ReturnType<typeof launchPersistentBrowser>>,
  createPageUrl: string
): Page | null {
  return (
    context.pages().find((page) => !page.isClosed() && page.url() === createPageUrl) ||
    null
  );
}

export async function reuseOrOpenCreatePage(
  context: Awaited<ReturnType<typeof launchPersistentBrowser>>,
  createPageUrl: string,
  currentPage?: Page
): Promise<Page> {
  const existingPage = findOpenCreatePage(context, createPageUrl);
  const page =
    existingPage ||
    (currentPage && !currentPage.isClosed() ? currentPage : await context.newPage());
  attachSafeDialogHandler(page);
  await closeCreatePagesExcept(context, [page]);
  await closeExtraPages(context, [page]);
  await page.bringToFront();
  if (page.url() !== createPageUrl) {
    await gotoWithTolerance(page, createPageUrl, 3500);
  }
  return page;
}
