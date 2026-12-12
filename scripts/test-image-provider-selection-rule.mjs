import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { requireAssetGatewayImageProvider, resolveImageGenerationProvider } from "../dist/src/autolist/image-generation-provider.js";
import { buildFallbackSourceJobFromPreflight } from "../dist/src/autolist/unsafe-publish-resume.js";
import { assertAutoListingControllerImageGenerationContract } from "../dist/src/autolist/image-generation-config.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "image-provider-selection-"));
const envFile = path.join(tmp, "gateway.env");
fs.writeFileSync(envFile, "export ASSET_GATEWAY_URL='http://127.0.0.1:8765'\nexport ASSET_GATEWAY_KEY='test-key'\n");
const canonicalConfigFile = path.join(tmp, "asset-gateway.json");
fs.writeFileSync(canonicalConfigFile, JSON.stringify({ provider: "asset-gateway", gatewayEnvFile: envFile, profile: "fast", width: 768, height: 768 }));

for (const invalid of [undefined, null, "", "openai-compatible", "none", "foo"]) {
  assert.throws(() => requireAssetGatewayImageProvider(invalid, "Provider test"), /provider.*asset-gateway/i);
  assert.throws(() => resolveImageGenerationProvider(invalid, false, "Real job test"), /provider.*asset-gateway/i);
}
assert.equal(resolveImageGenerationProvider("asset-gateway", false, "Real job test"), "asset-gateway");
assert.equal(resolveImageGenerationProvider("none", true, "Simulation test"), "none");
assert.throws(() => resolveImageGenerationProvider("openai-compatible", true, "Simulation test"), /asset-gateway.*none/i);

assert.doesNotThrow(() => assertAutoListingControllerImageGenerationContract({
  simulateOnly: false, imageGenerationProvider: "asset-gateway", imageGenerationConfigFile: canonicalConfigFile
}, process.cwd()));
assert.throws(() => assertAutoListingControllerImageGenerationContract({
  simulateOnly: false, imageGenerationProvider: "asset-gateway"
}, process.cwd()), /config file is required/i);
assert.doesNotThrow(() => assertAutoListingControllerImageGenerationContract({ simulateOnly: true, imageGenerationProvider: "none" }, process.cwd()));

const wrongConfig = path.join(tmp, "wrong.json");
fs.writeFileSync(wrongConfig, JSON.stringify({ provider: "openai-compatible" }));
assert.throws(() => assertAutoListingControllerImageGenerationContract({
  simulateOnly: false, imageGenerationProvider: "asset-gateway", imageGenerationConfigFile: wrongConfig
}, process.cwd()), /provider.*asset-gateway/i);

const doctor = spawnSync(process.execPath, [
  "dist/src/cli/doctor.js", "--auto-listing", "--require-image-generation",
  "--image-generation-provider", "asset-gateway", "--image-generation-config", canonicalConfigFile
], { encoding: "utf8" });
assert.equal(doctor.status, 0, `${doctor.stdout}\n${doctor.stderr}`);
assert.match(doctor.stdout, /OK local asset gateway config:/i);

const runtimeDir = path.join(tmp, "unsafe-runtime");
fs.mkdirSync(runtimeDir, { recursive: true });
fs.writeFileSync(path.join(runtimeDir, "preflight.json"), JSON.stringify({ source: {
  feishuProductDataFile: "products.json", feishuImageDir: "images", mainImageWorkDir: "main-images",
  qualificationDir: "qualifications", shopRootDir: "shops", imageGenerationProvider: "asset-gateway",
  imageGenerationConfigFile: canonicalConfigFile
} }));
assert.equal(buildFallbackSourceJobFromPreflight(process.cwd(), runtimeDir)?.input?.imageGenerationProvider, "asset-gateway");

console.log("image provider selection rule passed");
