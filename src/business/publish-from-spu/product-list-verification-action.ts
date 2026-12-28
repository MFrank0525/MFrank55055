import { markAnalysis, waitForAnalysis } from "../../browser/analysis-pace.js";
import { assertDoudianAccess } from "../../browser/doudian-access-action.js";
import { rethrowDoudianHold } from "../../browser/doudian-access-rules.js";
import path from "node:path";
import type { Locator } from "playwright";
import { getWorkspacePage, launchPersistentBrowser } from "../../browser/launch.js";
import { logInfo, logWarn } from "../../utils/logger.js";
import { savePageScreenshot } from "./browser-session.js";
import { ensureShopContext } from "./shop-switch-action.js";

const PRODUCT_LIST_URL = "https://fxg.jinritemai.com/ffa/g/list";

export interface DoudianProductListVerificationResult {
  found: boolean;
  title: string;
  shopFolder: string;
  shopName: string;
  countText: string;
  matchedRows: string[];
  pageUrl: string;
  screenshotFile: string;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, "").trim();
}

export interface ProductListDialogControl {
  visible: boolean;
  text: string;
  ariaLabel: string;
  className: string;
}

export function shouldFailClosedForUnknownProductListOverlay(input: {
  maskObserved: boolean;
  visibleDialogCount: number;
}): boolean {
  return input.maskObserved && input.visibleDialogCount > 0;
}

export interface QualityScoreWarningAcknowledgementCandidate {
  visible: boolean;
  text: string;
  hasQualityScoreWarningAncestor: boolean;
}

export function selectQualityScoreWarningAcknowledgement(
  candidates: QualityScoreWarningAcknowledgementCandidate[]
): number | undefined {
  const matches = candidates
    .map((candidate, index) => ({ candidate, index }))
    .filter(({ candidate }) => candidate.visible)
    .filter(({ candidate }) => normalizeText(candidate.text) === "知道了")
    .filter(({ candidate }) => candidate.hasQualityScoreWarningAncestor);
  if (matches.length > 1) {
    throw new Error(`Quality-score warning must expose one unique acknowledgement button, found ${matches.length}.`);
  }
  return matches[0]?.index;
}

export function isKnownCategoryMisplacementWarning(text: string): boolean {
  const normalized = normalizeText(text);
  return normalized.includes("检测到您有")
    && normalized.includes("商品类目错放")
    && normalized.includes("逾期未改会被平台下架")
    && normalized.includes("建议使用推荐类目")
    && normalized.includes("发起申诉");
}

export function selectCategoryMisplacementWarningCloseControl(
  controls: ProductListDialogControl[]
): number | undefined {
  const matches = controls
    .map((control, index) => ({ control, index }))
    .filter(({ control }) => control.visible)
    .filter(({ control }) => {
      const semantic = `${control.text} ${control.ariaLabel}`.replace(/\s+/g, "").trim();
      return /^(关闭|close|×)$/i.test(semantic)
        || /(^|[_-])close([_-]|$)|closeIcon/i.test(control.className);
    });
  if (matches.length > 1) {
    throw new Error(`Category-misplacement warning must expose one unique close control, found ${matches.length}.`);
  }
  return matches[0]?.index;
}

async function waitForUniqueProductListLocator(
  page: Awaited<ReturnType<typeof getWorkspacePage>>,
  label: string,
  resolve: () => Locator,
  timeoutMs = 20000
): Promise<Locator> {
  const deadline = Date.now() + timeoutMs;
  const observedCounts = new Set<number>();
  while (Date.now() < deadline) {
    const locator = resolve();
    const count = await locator.count().catch(() => 0);
    observedCounts.add(count);
    if (count === 1 && await locator.isVisible().catch(() => false)) {
      return locator;
    }
    await page.waitForTimeout(400);
  }
  throw new Error(
    `Doudian product list ${label} could not be uniquely resolved after ${timeoutMs}ms; visibleCounts=${[...observedCounts].join(",") || "none"}.`
  );
}

async function clickAllTab(page: Awaited<ReturnType<typeof getWorkspacePage>>): Promise<void> {
  const productStatusTabGroup = await waitForUniqueProductListLocator(
    page,
    "product status tab group",
    () => page
      .locator(".ecom-g-tabs-nav-list")
      .filter({ visible: true })
      .filter({ has: page.getByRole("tab", { name: "售卖中", exact: true }) })
  );
  const allTab = await waitForUniqueProductListLocator(
    page,
    "product status 全部 tab",
    () => productStatusTabGroup
      .getByRole("tab", { name: "全部", exact: true })
      .filter({ visible: true })
  );
  if ((await allTab.getAttribute("aria-selected")) === "true") {
    return;
  }
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await dismissProductListBlockingOverlays(page);
    await waitForAnalysis(page, "查看全部商品");
    await assertDoudianAccess(page);
    try {
      await allTab.click({ timeout: 8000 });
      for (let readback = 0; readback < 15; readback += 1) {
        await assertDoudianAccess(page);
        if ((await allTab.getAttribute("aria-selected").catch(() => null)) === "true") {
          return;
        }
        await page.waitForTimeout(200);
      }
      lastError = new Error("Doudian product status 全部 tab click did not produce selected-state readback.");
    } catch (error) {
      rethrowDoudianHold(error);
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Doudian product status 全部 tab click failed.");
}

async function resolveQualityScoreWarningAcknowledgement(
  page: Awaited<ReturnType<typeof getWorkspacePage>>
): Promise<Locator | undefined> {
  // Start from distinct button elements. Starting from every matching dialog wrapper
  // counts the same descendant once per nested modal container in Doudian's current DOM.
  const buttons = page.getByRole("button", { name: "知道了", exact: true });
  const candidates: QualityScoreWarningAcknowledgementCandidate[] = [];
  for (let index = 0; index < await buttons.count(); index += 1) {
    const button = buttons.nth(index);
    candidates.push({
      visible: await button.isVisible().catch(() => false),
      text: (await button.innerText().catch(() => "")).trim(),
      hasQualityScoreWarningAncestor: await button.evaluate((element) => {
        const selector = "[role='dialog'], [aria-modal='true'], .ecom-g-modal-wrap, .auxo-modal-wrap";
        let ancestor = element.parentElement;
        while (ancestor) {
          if (ancestor.matches(selector)
            && ((ancestor as HTMLElement).innerText || "").replace(/\s+/g, "").includes("商品质量分优化预警")) {
            return true;
          }
          ancestor = ancestor.parentElement;
        }
        return false;
      }).catch(() => false)
    });
  }
  const selectedIndex = selectQualityScoreWarningAcknowledgement(candidates);
  return selectedIndex === undefined ? undefined : buttons.nth(selectedIndex);
}

async function dismissProductListBlockingOverlays(
  page: Awaited<ReturnType<typeof getWorkspacePage>>
): Promise<void> {
  const deadline = Date.now() + 10000;
  let sawBlockingMask = false;
  while (Date.now() < deadline) {
    await assertDoudianAccess(page);
    const qualityScoreDialogs = page
      .locator("[role='dialog'], [aria-modal='true'], .ecom-g-modal-wrap, .auxo-modal-wrap")
      .filter({ visible: true })
      .filter({ hasText: /商品质量分优化预警/ });
    if ((await qualityScoreDialogs.count().catch(() => 0)) > 0) {
      const acknowledgeButton = await resolveQualityScoreWarningAcknowledgement(page);
      if (!acknowledgeButton) {
        throw new Error("Product list is blocked by 商品质量分优化预警 dialog, but it has no unique safe 知道了 button.");
      }
      await waitForAnalysis(page, "关闭质量提示");
      await assertDoudianAccess(page);
      await acknowledgeButton.click({ timeout: 8000 });
      for (let readback = 0; readback < 20 && await resolveQualityScoreWarningAcknowledgement(page); readback += 1) {
        await page.waitForTimeout(200);
      }
      if (await resolveQualityScoreWarningAcknowledgement(page)) {
        throw new Error("Product list 商品质量分优化预警 dialog remained visible after clicking 知道了.");
      }
      await page.waitForTimeout(350);
      continue;
    }
    const categoryWarnings = page
      .locator("[role='dialog'], [aria-modal='true'], .ecom-g-modal-wrap, .auxo-modal-wrap")
      .filter({ visible: true })
      .filter({ hasText: /商品类目错放/ });
    const categoryWarningCount = await categoryWarnings.count().catch(() => 0);
    if (categoryWarningCount > 0) {
      if (categoryWarningCount !== 1 || !isKnownCategoryMisplacementWarning(await categoryWarnings.first().innerText().catch(() => ""))) {
        throw new Error(`Product list category warning is not one exact known informational dialog; count=${categoryWarningCount}.`);
      }
      const warning = categoryWarnings.first();
      await page.keyboard.press("Escape");
      await warning.waitFor({ state: "hidden", timeout: 2000 }).catch(() => undefined);
      if (!await warning.isVisible().catch(() => false)) {
        await page.waitForTimeout(350);
        continue;
      }
      const controls = warning.locator("button,[role='button']");
      const candidates: ProductListDialogControl[] = [];
      for (let index = 0; index < await controls.count(); index += 1) {
        const control = controls.nth(index);
        candidates.push({
          visible: await control.isVisible().catch(() => false),
          text: (await control.innerText().catch(() => "")).trim(),
          ariaLabel: (await control.getAttribute("aria-label")) || "",
          className: (await control.getAttribute("class")) || ""
        });
      }
      const closeIndex = selectCategoryMisplacementWarningCloseControl(candidates);
      if (closeIndex === undefined) {
        throw new Error("Known category-misplacement warning has no unique safe close control.");
      }
      await waitForAnalysis(page, "关闭商品列表提示");
      await assertDoudianAccess(page);
      await controls.nth(closeIndex).click({ timeout: 8000 });
      await warning.waitFor({ state: "hidden", timeout: 8000 });
      await page.waitForTimeout(350);
      continue;
    }
    const dialogs = page
      .locator("[role='dialog'], [aria-modal='true'], .ecom-g-modal-wrap, .index_autoOptmModalWrapper__yQ2hV")
      .filter({ visible: true })
      .filter({ hasText: /属性自动优化/ });
    const dialogCount = await dialogs.count().catch(() => 0);
    if (dialogCount > 0) {
      const closeButton = dialogs
        .getByRole("button", { name: "Close", exact: true })
        .filter({ visible: true });
      if ((await closeButton.count()) !== 1) {
        throw new Error("Product list is blocked by 属性自动优化 dialog, but its safe Close button is not unique.");
      }
      await waitForAnalysis(page, "关闭商品列表弹窗");
      await assertDoudianAccess(page);
      await closeButton.click({ timeout: 8000 });
      await page.waitForTimeout(350);
      continue;
    }
    const blockingMasks = page.locator(".auxo-modal-mask, .ecom-g-modal-mask").filter({ visible: true });
    const maskCount = await blockingMasks.count().catch(() => 0);
    if (maskCount === 0) {
      return;
    }
    sawBlockingMask = true;
    await page.waitForTimeout(400);
  }
  const visibleDialogs = page
    .locator("[role='dialog'], [aria-modal='true'], .ecom-g-modal-wrap, .auxo-modal-wrap")
    .filter({ visible: true });
  const visibleDialogCount = await visibleDialogs.count().catch(() => 0);
  const visibleDialogText = await visibleDialogs
    .evaluateAll((dialogs) => dialogs
      .map((dialog) => ((dialog as HTMLElement).innerText || "").replace(/\s+/g, " ").trim().slice(0, 160))
      .filter(Boolean)
      .slice(0, 3))
    .catch(() => [] as string[]);
  if (!shouldFailClosedForUnknownProductListOverlay({ maskObserved: sawBlockingMask, visibleDialogCount })) {
    // Doudian occasionally leaves a mask mounted after its dialog has already been
    // detached. Playwright still considers that full-page node visible even when the
    // page is visually and interactively usable. Do not turn an orphan mask into a
    // false business blocker; the following locator actions retain their own strict
    // actionability checks and will still fail if the mask really intercepts input.
    logWarn("Ignoring orphan product-list modal mask after its dialog disappeared; continuing with actionability checks.");
    return;
  }
  throw new Error(
    `Product list remains blocked by an unrecognized modal overlay; maskObserved=${sawBlockingMask}; dialogCount=${visibleDialogCount}; dialogs=${visibleDialogText.join(" | ") || "no-text"}.`
  );
}

async function clickProductListSearch(
  page: Awaited<ReturnType<typeof getWorkspacePage>>,
  searchInput: Locator
): Promise<void> {
  const searchForm = searchInput.locator("xpath=ancestor::form[1]");
  if ((await searchForm.count()) !== 1) {
    throw new Error("Product list title search form could not be uniquely resolved from its input.");
  }
  const queryButton = searchForm.getByRole("button", { name: "查询", exact: true });
  if ((await queryButton.count()) !== 1) {
    throw new Error("Product list title query button is not unique inside its search form.");
  }
  await dismissProductListBlockingOverlays(page);
  await waitForAnalysis(page, "提交商品查询");
  await assertDoudianAccess(page);
  await queryButton.click({ timeout: 8000 });
}

export function isSettledExactTitlePositiveEvidence(input: {
  queryMatches: boolean;
  count: number;
  visibleResultRows: number;
  visibleLoadingIndicators: number;
}): boolean {
  return input.queryMatches
    && Number.isFinite(input.count)
    && input.count > 0
    && input.visibleResultRows > 0;
}

async function waitForProductListQuerySettlement(
  page: Awaited<ReturnType<typeof getWorkspacePage>>,
  title: string,
  timeoutMs = 30000
): Promise<{ countText: string }> {
  const deadline = Date.now() + timeoutMs;
  let lastEvidence = "query-not-observed";
  let stableEmptyEvidenceCount = 0;
  while (Date.now() < deadline) {
    await assertDoudianAccess(page);
    const pageUrl = page.url();
    let queryTitle = "";
    try {
      queryTitle = new URL(pageUrl).searchParams.get("product_id") || "";
    } catch {
      queryTitle = "";
    }
    const bodyText = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
    const countText = bodyText.match(/共\s*\d+\s*条/)?.[0] || "";
    const count = Number(countText.match(/\d+/)?.[0] || NaN);
    const visibleEmptyStates = await page
      .getByText("暂无数据", { exact: true })
      .filter({ visible: true })
      .count()
      .catch(() => 0);
    const visibleResultRows = await page
      .locator("tbody tr, .auxo-table-row, .ecom-table-row")
      .filter({ visible: true })
      .count()
      .catch(() => 0);
    const visibleLoadingIndicators = await page
      .locator(".auxo-spin-spinning, .ecom-g-spin-spinning, [aria-busy='true']")
      .filter({ visible: true })
      .count()
      .catch(() => 0);
    const queryMatches = normalizeText(queryTitle) === normalizeText(title);
    lastEvidence = [
      `queryMatches=${queryMatches}`,
      `countText=${countText || "missing"}`,
      `rows=${visibleResultRows}`,
      `emptyStates=${visibleEmptyStates}`,
      `loading=${visibleLoadingIndicators}`
    ].join(",");
    if (queryMatches && Number.isFinite(count) && count === 0 && visibleEmptyStates > 0 && visibleLoadingIndicators === 0) {
      stableEmptyEvidenceCount += 1;
      if (stableEmptyEvidenceCount >= 3) {
        return { countText };
      }
    } else {
      stableEmptyEvidenceCount = 0;
    }
    if (isSettledExactTitlePositiveEvidence({
      queryMatches,
      count,
      visibleResultRows,
      visibleLoadingIndicators
    })) {
      return { countText };
    }
    await page.waitForTimeout(400);
  }
  throw new Error(`Doudian product list exact-title query did not settle after ${timeoutMs}ms; ${lastEvidence}.`);
}

export async function verifyPublishedProductInDoudianList(input: {
  runtimeDir: string;
  shopFolder: string;
  title: string;
}): Promise<DoudianProductListVerificationResult> {
  const title = input.title.trim();
  if (!title) {
    throw new Error("Doudian list verification requires a non-empty product title.");
  }

  const beforeNavigation = (page: Awaited<ReturnType<typeof getWorkspacePage>>) => waitForAnalysis(page, "打开抖店工作台");
  const context = await launchPersistentBrowser(beforeNavigation);
  const page = await getWorkspacePage(context, "shop", beforeNavigation);
  const stopPacing = markAnalysis(page);
  try {
    const shopName = await ensureShopContext(page, input.runtimeDir, input.shopFolder);
    await waitForAnalysis(page, "打开商品列表");
    await assertDoudianAccess(page);
    await page.goto(PRODUCT_LIST_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(1800);
    await dismissProductListBlockingOverlays(page);
    await clickAllTab(page);
    await page.waitForTimeout(800);
    await dismissProductListBlockingOverlays(page);

    const searchInput = await waitForUniqueProductListLocator(
      page,
      "title search input",
      () => page
        .getByPlaceholder("请输入商品名称/商品ID/商家编码，多条可用逗号隔开")
        .filter({ visible: true })
    );
    await waitForAnalysis(page, "输入商品查询词");
    await assertDoudianAccess(page);
    await searchInput.fill(title, { timeout: 15000 });
    await clickProductListSearch(page, searchInput);
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    const { countText } = await waitForProductListQuerySettlement(page, title);

    const normalizedTitle = normalizeText(title);
    const matchedRows = await page.locator("tbody tr, .auxo-table-row, .ecom-table-row").filter({ visible: true })
      .evaluateAll((rows, expectedTitle) =>
        rows
          .map((row) => (row as HTMLElement).innerText || "")
          .filter((text) => text.replace(/\s+/g, "").includes(String(expectedTitle)))
          .slice(0, 5),
        normalizedTitle
      )
      .catch(() => [] as string[]);
    await assertDoudianAccess(page);
    const found = matchedRows.length > 0;
    const screenshotFile = await savePageScreenshot(
      page,
      input.runtimeDir,
      `doudian-list-full-title-${path.basename(input.shopFolder)}-${found ? "found" : "not-found"}.png`
    ).catch(() => "");

    logInfo(
      `Doudian list full-title verification ${found ? "found" : "not found"}: ${path.basename(input.shopFolder)} - ${title}`
    );

    return {
      found,
      title,
      shopFolder: input.shopFolder,
      shopName,
      countText,
      matchedRows,
      pageUrl: page.url(),
      screenshotFile
    };
  } catch (error) {
    if (!page.isClosed()) await assertDoudianAccess(page);
    const failureScreenshot = await savePageScreenshot(
      page,
      input.runtimeDir,
      `doudian-list-verification-failed-${path.basename(input.shopFolder)}.png`
    ).catch(() => "");
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message} failureScreenshot=${failureScreenshot || "missing"}`);
  } finally {
    stopPacing();
    await context.close().catch(() => {});
  }
}
