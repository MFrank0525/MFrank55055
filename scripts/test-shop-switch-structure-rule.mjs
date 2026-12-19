import assert from "node:assert/strict";
import fs from "node:fs";

const source = [
  fs.readFileSync("src/business/publish-from-spu.ts", "utf8"),
  fs.readFileSync("src/business/publish-from-spu/shop-switch-action.ts", "utf8")
].join("\n");

function functionBody(name) {
  const match = source.match(new RegExp(`async function ${name}\\([\\s\\S]*?\\n}\\n(?=\\n(?:export )?async function|\\nexport \\{|\\nfunction|\\ninterface|\\ntype|$)`));
  assert.ok(match, `missing function ${name}`);
  return match[0];
}

for (const name of [
  "clickTopRightShopMenu",
  "dismissKnownShopSwitchInformationalOverlay",
  "clickVisibleActionText",
  "clickShopSwitchEntry",
  "recoverTransientShopSwitchError",
  "isChooseShopSurfaceVisible",
  "isChooseShopLoadingSurfaceVisible",
  "waitForChooseShopSurfaceReady",
  "getChooseShopDialog",
  "isTopRightShopMenuLoading",
  "waitForTopRightShopMenuLoadingToSettle",
  "selectShopFromDialogExact",
  "selectShopFromDialogByVisibleText",
  "selectShopFromDialog",
  "ensureShopContextAttempt",
  "ensureShopContext"
]) {
  const body = functionBody(name);
  assert.ok(!body.includes("page.mouse.click"), `${name} must not use coordinate mouse clicks for shop switching`);
  assert.ok(!body.includes("boundingBox("), `${name} must not derive coordinates from bounding boxes for shop switching`);
}

assert.match(
  functionBody("clickTopRightShopMenu"),
  /headerShopName/,
  "Top-right shop menu opening must target the Doudian header shop-name structure"
);
assert.match(
  functionBody("dismissKnownShopSwitchInformationalOverlay"),
  /平台已为您开通[\s\S]*优质快递服务[\s\S]*平台智能透标模式[\s\S]*locator\("button, \[role='button'\][\s\S]*closeControl\.click\([\s\S]*remainedVisible/,
  "Known shop-switch informational overlays must be closed through a scoped DOM control with visibility readback"
);
assert.match(
  functionBody("ensureShopContextAttempt"),
  /dismissKnownShopSwitchInformationalOverlay\(page\)[\s\S]*waitForTopRightShopMenuAnchor/,
  "Shop switching must dismiss known blocking informational overlays before opening the header menu"
);
assert.match(
  functionBody("isTopRightShopMenuLoading"),
  /\[aria-busy='true'\][\s\S]*role='tooltip'[\s\S]*window\.innerWidth \* 0\.68/,
  "Account-menu readiness must use the scoped aria-busy loading signal instead of treating blurred metadata as actionable"
);
assert.match(
  functionBody("ensureShopContextAttempt"),
  /isChooseShopSurfaceVisible\(page\)[\s\S]*selectShopFromDialog\(page, expectedShopName\)[\s\S]*readCurrentShopNameFromMenu/,
  "The post-login full-page shop chooser must be selected and identity-verified before the header-menu path"
);
assert.ok(
  functionBody("ensureShopContextAttempt").indexOf("isChooseShopSurfaceVisible(page)") <
    functionBody("ensureShopContextAttempt").indexOf("waitForTopRightShopMenuAnchor(page"),
  "The post-login chooser must be handled before waiting for a workspace header that does not exist yet"
);
assert.match(
  functionBody("ensureShopContextAttempt"),
  /for \(let attempt[\s\S]*detectCurrentShopName\(page\)[\s\S]*isExpectedShopContext[\s\S]*clickTopRightShopMenu/,
  "Every shop-switch retry must re-read the canonical header identity before depending on account-menu metadata"
);
assert.doesNotMatch(
  functionBody("clickTopRightShopMenu"),
  /document\.body\??\.innerText|document\.body\.innerText/,
  "Shop menu visibility must not use whole-page text because loading shells and unrelated menus can create false positives"
);
assert.match(
  functionBody("clickTopRightShopMenu"),
  /rect\.top < 180[\s\S]*rect\.left > window\.innerWidth \* 0\.68/,
  "Shop menu visibility evidence must be scoped to the visible top-right header region"
);
assert.doesNotMatch(
  functionBody("waitForTopRightShopMenuAnchor"),
  /document\.body\??\.innerText|document\.body\.innerText/,
  "Shop menu anchor readiness must not treat unrelated whole-page text as a ready header"
);
assert.match(
  functionBody("clickTopRightShopMenu"),
  /locator\(/,
  "Top-right shop menu opening must prefer a structural Playwright locator before DOM fallbacks"
);
assert.match(
  functionBody("saveShopSwitchDomSnapshot"),
  /topRightCandidates[\s\S]*document\.documentElement\.outerHTML[\s\S]*html\.trim\(\)/,
  "Shop-switch failure evidence must fall back to scoped header DOM and finally full HTML instead of writing an empty snapshot"
);
assert.match(
  functionBody("clickShopSwitchEntry"),
  /getByText\("切换组织\/店铺", \{ exact: true \}\)/,
  "Shop switching must click the visible structural text entry for 切换组织/店铺"
);
assert.match(
  functionBody("clickVisibleActionText"),
  /match\.click\(\)/,
  "Visible action text fallback must click the matched action instead of only reporting it found"
);
assert.match(
  functionBody("clickShopSwitchEntry"),
  /item\.click\(\)/,
  "Shop switch DOM fallback must click the matched entry instead of only reporting it found"
);
assert.match(
  source,
  /isNavigationContextDestroyedError/,
  "Shop switching must treat navigation-destroyed evaluate contexts as a recoverable navigation signal"
);
assert.match(
  functionBody("isChooseShopSurfaceVisible"),
  /isNavigationContextDestroyedError/,
  "Waiting for the shop dialog must not fail when selecting a shop destroys the old execution context"
);
assert.match(
  functionBody("isChooseShopLoadingSurfaceVisible"),
  /role='dialog'[\s\S]*aria-modal='true'[\s\S]*加载中[\s\S]*rect\.width >= 300[\s\S]*rect\.height >= 240/,
  "Shop switching must recognize a scoped visible loading chooser shell before declaring the dialog missing"
);
assert.match(
  functionBody("waitForChooseShopSurfaceReady"),
  /isChooseShopSurfaceVisible\(page\)[\s\S]*isChooseShopLoadingSurfaceVisible\(page\)[\s\S]*return sawLoading \? "loading" : "absent"/,
  "Shop chooser readiness must preserve ready, loading, and absent as distinct states"
);
assert.match(
  functionBody("ensureShopContextAttempt"),
  /waitForChooseShopSurfaceReady\(page\)[\s\S]*dialogState === "loading"[\s\S]*gotoWithTolerance\(page, PLATFORM_SPU_URL[\s\S]*continue/,
  "A loading shop chooser must recover through bounded canonical-page retries instead of being reported missing"
);
assert.match(
  functionBody("selectShopFromDialogByVisibleText"),
  /isNavigationContextDestroyedError/,
  "Shop selection must not report target missing when a successful click immediately navigates"
);
assert.match(
  functionBody("selectShopFromDialogByVisibleText"),
  /const clickTarget = nameNode;[\s\S]*clickTarget\.click\(\)/,
  "Visible-text shop selection must click the exact shop-name node instead of a decorative SVG"
);
assert.match(
  functionBody("selectShopFromDialogExact"),
  /getByText\(expectedShopName, \{ exact: true \}\)[\s\S]*nameNode as HTMLElement\)\.click\(\)/,
  "Exact shop selection fallback must use the exact visible shop text without obsolete hashed classes"
);
assert.match(
  functionBody("getChooseShopDialog"),
  /getByText\("请选择店铺", \{ exact: true \}\)[\s\S]*locator\("xpath=\.\."\)/,
  "The chooser root must support the exact heading container used by the post-login full-page shop selector"
);
assert.match(
  functionBody("selectShopFromDialog"),
  /targetNode\.click\(\)/,
  "Generic shop selection fallback must actually click the matched target instead of only reporting it found"
);
for (const name of ["selectShopFromDialogExact", "selectShopFromDialogByVisibleText", "selectShopFromDialog"]) {
  assert.ok(
    !functionBody(name).includes('querySelectorAll("svg'),
    `${name} must not choose decorative SVG nodes as the shop-card click target`
  );
}
assert.match(
  functionBody("ensureShopContextAttempt"),
  /if \(dialogState !== "ready"\) \{[\s\S]*confirmDoudianLoginRequired\(page\)[\s\S]*Doudian login required[\s\S]*shop-switch-dialog-missing/,
  "A missing shop switch dialog must be reclassified as login expiry when the page has landed on the Doudian login screen"
);
assert.match(
  functionBody("confirmDoudianLoginRequired"),
  /isDoudianLoginRequired\(page\)[\s\S]*gotoWithTolerance\(page,\s*PLATFORM_SPU_URL[\s\S]*isDoudianLoginRequired\(page\)/,
  "Shop switching must confirm a login redirect after bounded canonical navigation before stopping the batch"
);
assert.match(
  functionBody("recoverTransientShopSwitchError"),
  /filter\(\{ hasText: "似乎出现了一些错误" \}\)[\s\S]*getByRole\("button", \{ name: "重试", exact: true \}\)/,
  "Shop switching must scope the exact retry button to the transient Doudian error modal"
);
assert.match(
  functionBody("recoverTransientShopSwitchError"),
  /waitForChooseShopDialog\(page\)[\s\S]*errorDialog\.isVisible/,
  "Transient shop-switch recovery must read back either the chooser dialog or dismissal of the error modal"
);
assert.match(
  functionBody("ensureShopContextAttempt"),
  /dialogState === "absent"[\s\S]*recoverTransientShopSwitchError\(page\)/,
  "A missing shop chooser must attempt bounded recovery of the Doudian transient error modal"
);
assert.match(
  functionBody("ensureShopContextAttempt"),
  /if \(selectionDecision\.action !== "selected"\)[\s\S]*shop-switch-target-missing[\s\S]*`\$\{evidenceName\}\.html`[\s\S]*`\$\{evidenceName\}\.png`/,
  "A target-selection failure must retain both DOM and screenshot evidence"
);
assert.match(
  functionBody("ensureShopContextAttempt"),
  /chooserVisibleAfterSelection[\s\S]*detectCurrentShopName[\s\S]*currentShopMatchedAfterSelection[\s\S]*evaluateShopTargetSelectionState\([\s\S]*retry_transient_page[\s\S]*continue/,
  "A vanished chooser must first verify the exact current shop, then retry only when navigation remains unverified"
);

console.log("shop switch structure rule passed");

import { resolveShopMenuClickTimeout } from "../dist/src/business/publish-from-spu/publish-rules.js";
const clickTimeout = new Error("locator.click: Timeout 3000ms exceeded. element is not stable; element is not visible");
clickTimeout.name = "TimeoutError";
assert.equal(resolveShopMenuClickTimeout(clickTimeout,"ready",0),"read_dialog");
assert.equal(resolveShopMenuClickTimeout(clickTimeout,"loading",1),"read_dialog");
assert.equal(resolveShopMenuClickTimeout(clickTimeout,"absent",1),"retry_menu");
assert.equal(resolveShopMenuClickTimeout(clickTimeout,"absent",2),"throw");
assert.equal(resolveShopMenuClickTimeout(new Error("access restricted"),"absent",0),"throw");
assert.equal(resolveShopMenuClickTimeout(Object.assign(new Error("locator.click: Timeout 3000ms exceeded."),{name:"TimeoutError"}),"absent",0),"throw");
assert.match(functionBody("ensureShopContextAttempt"), /clickShopSwitchEntry\(page\)[\s\S]*assertDoudianAccess\(page\)[\s\S]*waitForChooseShopSurfaceReady\(page, 1500\)[\s\S]*resolveShopMenuClickTimeout/);
