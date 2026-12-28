import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tsImport } from "tsx/esm/api";

const { buildAutoListingPreflightSummary } = await tsImport("../src/autolist/preflight.ts", import.meta.url);
const { prepareTestRunOutputs } = await tsImport("../src/autolist/prepare-test-run.ts", import.meta.url);
const { getShopSpecs } = await tsImport("../src/autolist/shop-rules.ts", import.meta.url);

const root = fs.mkdtempSync(path.join(os.tmpdir(), "listing-preflight-"));
try {
  const runtimeDir = path.join(root, "fixture-run");
  const input = {
    simulateOnly: false,
    feishuImageDir: path.join(root, "sources"),
    mainImageWorkDir: path.join(root, "images"),
    titleDir: path.join(root, "titles"),
    shopRootDir: path.join(root, "shops"),
    imageGenerationProvider: "openai-compatible"
  };
  for (const dir of [runtimeDir, input.feishuImageDir, input.mainImageWorkDir, input.titleDir, input.shopRootDir]) {
    fs.mkdirSync(dir);
  }
  for (const { shopCode } of getShopSpecs()) fs.mkdirSync(path.join(input.shopRootDir, shopCode));
  fs.writeFileSync(path.join(input.feishuImageDir, "reference.png"), "fixture");

  // The orchestrator writes the current preflight before clearing stale outputs.
  const report = buildAutoListingPreflightSummary({ runtimeDir, input });
  assert.deepEqual(report.errors, []);
  assert.equal(report.simulateOnly, false);
  const preflight = path.join(runtimeDir, "preflight.json");
  const original = JSON.stringify(report, null, 2) + "\n";
  fs.writeFileSync(preflight, original);
  const stale = [
    path.join(runtimeDir, "preflight.json.bak"),
    path.join(runtimeDir, "result.json"),
    path.join(input.mainImageWorkDir, "old.png"),
    path.join(input.titleDir, "old.xlsx")
  ];
  for (const file of stale) fs.writeFileSync(file, "stale");
  const clean = (enabled, simulateOnly) => prepareTestRunOutputs({ ...input, runtimeDir, enabled, simulateOnly });
  assert.deepEqual(clean(false, false), []);
  assert.deepEqual(clean(true, true), []);
  const removed = clean(true, false);
  assert.ok(fs.existsSync(preflight), "Pre-run cleanup deleted the current run's preflight.json");
  assert.equal(fs.readFileSync(preflight, "utf8"), original);
  assert.deepEqual(removed.sort(), stale.sort());
  assert.ok(stale.every(file => !fs.existsSync(file)));
  assert.deepEqual(clean(true, false), []);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log("Current preflight survives pre-run cleanup.");
