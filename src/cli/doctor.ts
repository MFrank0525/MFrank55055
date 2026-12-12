import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { resolveBrowserExecutable } from "../browser/launch.js";
import { getShopSpecs } from "../autolist/product-category.js";
import { readOpenAiCompatibleImageGenerationConfig } from "../autolist/image-generation-config.js";
import { readAssetGatewayConfig } from "../autolist/asset-gateway-client.js";
import {
  requireAssetGatewayImageProvider,
  resolveImageGenerationProvider
} from "../autolist/image-generation-provider.js";
import { validateFeishuProductPayload } from "../feishu/cache-contract.js";
import { loadFeishuBitableConfig } from "../feishu/config.js";
import { getPythonCommand, sanitizePythonRuntimeEnv } from "../utils/platform.js";
import { LOCAL_QWEN_SCENE_MODEL } from "../autolist/qwen-scene-planner.js";
import { LOCAL_QWEN_VISION_MODEL } from "../autolist/main-image-scene-adherence-rules.js";
import { requireLocalOllamaHost } from "../autolist/local-ollama-rules.js";
import { assertLocalVisionModelContract } from "../autolist/local-vision-ollama-contract.js";

interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
  required?: boolean;
}

type DoctorMode = "base" | "publish" | "auto-listing" | "feishu" | "all";

interface DoctorOptions {
  requireImageGeneration: boolean;
  imageGenerationProvider: unknown;
  imageGenerationProviderSupplied: boolean;
  imageGenerationConfigFile: string;
}

interface AutoListingJobSummary {
  input?: {
    simulateOnly?: boolean;
    imageGenerationProvider?: unknown;
    imageGenerationConfigFile?: string;
    pauseSignalFile?: string;
    startStep?: string;
  };
}

function exists(targetPath: string): boolean {
  return fs.existsSync(path.resolve(targetPath));
}

function parseJsonFile(filePath: string): void {
  JSON.parse(fs.readFileSync(path.resolve(filePath), "utf8"));
}

function checkJson(filePath: string): CheckResult {
  try {
    parseJsonFile(filePath);
    return { name: filePath, ok: true, detail: "valid JSON" };
  } catch (error) {
    return { name: filePath, ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

function checkBrowser(): CheckResult {
  try {
    const executablePath = resolveBrowserExecutable();
    return {
      name: "Runtime browser executable",
      ok: true,
      detail: executablePath
    };
  } catch (error) {
    return {
      name: "Runtime browser executable",
      ok: false,
      detail: error instanceof Error ? error.message : String(error)
    };
  }
}

function checkCommand(
  name: string,
  command: string,
  args: string[] = ["--version"],
  required = true,
  env: NodeJS.ProcessEnv = process.env
): CheckResult {
  try {
    const output = execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env }).trim();
    return { name, ok: true, detail: output.split(/\r?\n/)[0] || command, required };
  } catch (error) {
    return {
      name,
      ok: !required,
      detail: `not available: ${command}`,
      required
    };
  }
}

function checkNotGitTracked(name: string, targetPath: string): CheckResult {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    return {
      name,
      ok: true,
      detail: `not present: ${resolved}`,
      required: false
    };
  }
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", targetPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
    return {
      name,
      ok: false,
      detail: `tracked by git and must be removed from the index: ${targetPath}`
    };
  } catch {
    return {
      name,
      ok: true,
      detail: `present locally but not git-tracked: ${targetPath}`,
      required: false
    };
  }
}


function checkOpenAiCompatibleImageGenerationConfig(configFile: string, required: boolean): CheckResult {
  const resolved = path.resolve(configFile || "input/image-generation.config.json");
  if (!fs.existsSync(resolved)) {
    return {
      name: "local asset gateway config",
      ok: !required,
      required,
      detail: `missing: ${resolved}`
    };
  }
  try {
    const parsed = readAssetGatewayConfig(resolved);
    return {
      name: "local asset gateway config",
      ok: true,
      required,
      detail: `${resolved}; gateway=${parsed.gatewayUrl}; profile=${parsed.profile}; apiKey=present`
    };
  } catch (error) {
    return {
      name: "local asset gateway config",
      ok: !required,
      required,
      detail: error instanceof Error ? error.message : String(error)
    };
  }
}

function checkPath(name: string, targetPath: string, required = true): CheckResult {
  const ok = exists(targetPath);
  return {
    name,
    ok: required ? ok : true,
    detail: ok ? path.resolve(targetPath) : `missing: ${path.resolve(targetPath)}`,
    required
  };
}

function parseMode(argv: string[]): DoctorMode {
  if (argv.includes("--all")) {
    return "all";
  }
  if (argv.includes("--publish")) {
    return "publish";
  }
  if (argv.includes("--auto-listing")) {
    return "auto-listing";
  }
  if (argv.includes("--feishu")) {
    return "feishu";
  }
  return "base";
}

function parseOptions(argv: string[]): DoctorOptions {
  const configIndex = argv.indexOf("--image-generation-config");
  const providerIndex = argv.indexOf("--image-generation-provider");
  return {
    requireImageGeneration: argv.includes("--require-image-generation"),
    imageGenerationProvider: providerIndex >= 0 ? argv[providerIndex + 1] : undefined,
    imageGenerationProviderSupplied: providerIndex >= 0,
    imageGenerationConfigFile:
      configIndex >= 0 ? argv[configIndex + 1] || "input/image-generation.config.json" : "input/image-generation.config.json"
  };
}

function baseChecks(): CheckResult[] {
  return [
  checkPath("node_modules", "node_modules"),
  checkBrowser(),
  checkJson("input/publish-from-spu.job.example.json"),
  checkJson("input/auto-listing.job.example.json"),
  checkCommand("Python", getPythonCommand(), ["--version"], true, sanitizePythonRuntimeEnv()),
  checkNotGitTracked("secret file guard: Feishu config", "input/feishu-bitable.config.json"),
  checkNotGitTracked("secret file guard: image generation config", "input/image-generation.config.json"),
  checkNotGitTracked("secret file guard: browser storage", "data/browser-profile"),
  checkNotGitTracked("secret file guard: fallback browser storage", "data/browser-profile-fallback"),
  checkNotGitTracked("secret file guard: cookie artifacts", "cookies.json"),
  checkNotGitTracked("runtime data guard", "data"),
  checkNotGitTracked("output guard", "output")
  ];
}

function publishChecks(): CheckResult[] {
  return [
    checkJson("input/publish-from-spu.job.example.json")
  ];
}

function checkAutoListingProductInfoSource(): CheckResult {
  const feishuData = path.resolve("data/feishu/products.json");
  if (fs.existsSync(feishuData)) {
    return { name: "auto-listing product info source", ok: true, detail: `${feishuData} (canonical Feishu source)` };
  }
  return {
    name: "auto-listing product info source",
    ok: false,
    detail: `missing canonical Feishu product data: ${feishuData}`
  };
}

function checkLocalQwenModels(): CheckResult[] {
  let host: string;
  try {
    host = requireLocalOllamaHost(process.env.OLLAMA_HOST);
    const raw = execFileSync("curl", ["--silent", "--show-error", "--fail", `${host}/api/tags`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    });
    const models = (JSON.parse(raw) as { models?: Array<{ name?: string; model?: string }> }).models || [];
    const sceneAvailable = models.some((item) => item.name === LOCAL_QWEN_SCENE_MODEL || item.model === LOCAL_QWEN_SCENE_MODEL);
    const sceneResult: CheckResult = {
      name: "local Qwen scene planner",
      ok: sceneAvailable,
      detail: sceneAvailable
        ? `${host}; model=${LOCAL_QWEN_SCENE_MODEL}`
        : `${host}; required model missing: ${LOCAL_QWEN_SCENE_MODEL}`
    };
    const visionAvailable = models.some((item) => item.name === LOCAL_QWEN_VISION_MODEL || item.model === LOCAL_QWEN_VISION_MODEL);
    if (!visionAvailable) {
      return [sceneResult, {
        name: "local Qwen visual scene gate",
        ok: false,
        detail: `${host}; required model missing: ${LOCAL_QWEN_VISION_MODEL}`
      }];
    }
    try {
      const showRaw = execFileSync("curl", [
        "--silent", "--show-error", "--fail",
        "-H", "content-type: application/json",
        "-d", JSON.stringify({ model: LOCAL_QWEN_VISION_MODEL }),
        `${host}/api/show`
      ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      assertLocalVisionModelContract(JSON.parse(showRaw));
      return [sceneResult, {
        name: "local Qwen visual scene gate",
        ok: true,
        detail: `${host}; model=${LOCAL_QWEN_VISION_MODEL}; renderer=qwen3-vl-instruct; parser=qwen3-vl-instruct`
      }];
    } catch (error) {
      return [sceneResult, {
        name: "local Qwen visual scene gate",
        ok: false,
        detail: `${host}; model contract invalid: ${error instanceof Error ? error.message : String(error)}`
      }];
    }
  } catch (error) {
    return ["local Qwen scene planner", "local Qwen visual scene gate"].map((name) => ({
      name,
      ok: false,
      detail: `local loopback unavailable: ${error instanceof Error ? error.message : String(error)}`
    }));
  }
}

function checkAutoListingShopFolders(): CheckResult {
  const root = path.resolve("input/auto-listing/shops");
  if (!fs.existsSync(root)) {
    return { name: "auto-listing shop folders", ok: false, detail: `missing: ${root}` };
  }
  const existing = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const missing = getShopSpecs().filter((shop) => {
    const expectedName = `${shop.shopCode}${shop.watermarkText}`;
    return !existing.includes(expectedName);
  });
  if (missing.length > 0) {
    return {
      name: "auto-listing shop folders",
      ok: false,
      detail: `missing canonical shop folder(s): ${missing.map((shop) => `${shop.shopCode}${shop.watermarkText}`).join(", ")}`
    };
  }
  return { name: "auto-listing shop folders", ok: true, detail: root };
}

function checkAutoListingJobFile(jobFile: string): CheckResult {
  const resolved = path.resolve(jobFile);
  if (!fs.existsSync(resolved)) {
    return {
      name: `auto-listing job: ${path.basename(jobFile)}`,
      ok: true,
      required: false,
      detail: `not present: ${resolved}`
    };
  }
  try {
    const job = JSON.parse(fs.readFileSync(resolved, "utf8")) as AutoListingJobSummary;
    const input = job.input || {};
    resolveImageGenerationProvider(
      input.imageGenerationProvider,
      input.simulateOnly !== false,
      `Auto listing job ${resolved}`
    );
    if (input.simulateOnly === false) {
      const configFile = input.imageGenerationConfigFile || "input/image-generation.config.json";
      const configCheck = checkOpenAiCompatibleImageGenerationConfig(configFile, true);
      if (!configCheck.ok) {
        return {
          name: `auto-listing job: ${path.basename(jobFile)}`,
          ok: false,
          detail: `real job image generation config invalid: ${configCheck.detail}`
        };
      }
    }
    if (input.simulateOnly === false && !input.pauseSignalFile) {
      return {
        name: `auto-listing job: ${path.basename(jobFile)}`,
        ok: false,
        detail: "real job missing pauseSignalFile"
      };
    }
    if (input.startStep === "discovered") {
      return {
        name: `auto-listing job: ${path.basename(jobFile)}`,
        ok: false,
        detail: "uses removed startStep=discovered; use source_images_discovered"
      };
    }
    return {
      name: `auto-listing job: ${path.basename(jobFile)}`,
      ok: true,
      detail: `${resolved}; simulateOnly=${String(input.simulateOnly ?? true)}`
    };
  } catch (error) {
    return {
      name: `auto-listing job: ${path.basename(jobFile)}`,
      ok: false,
      detail: error instanceof Error ? error.message : String(error)
    };
  }
}

function checkAutoListingJobFiles(): CheckResult[] {
  const inputDir = path.resolve("input");
  if (!fs.existsSync(inputDir)) {
    return [];
  }
  return fs
    .readdirSync(inputDir)
    .filter((name) => /^auto-listing\.job.*\.json$/i.test(name))
    .sort((a, b) => a.localeCompare(b, "zh-CN"))
    .map((name) => checkAutoListingJobFile(path.join("input", name)));
}

function autoListingChecks(options: DoctorOptions): CheckResult[] {
  const providerChecks: CheckResult[] = [];
  if (options.requireImageGeneration || options.imageGenerationProviderSupplied) {
    try {
      requireAssetGatewayImageProvider(options.imageGenerationProvider, "Doctor CLI");
      providerChecks.push({
        name: "image generation provider selection",
        ok: true,
        detail: "asset-gateway"
      });
    } catch (error) {
      providerChecks.push({
        name: "image generation provider selection",
        ok: false,
        detail: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return [
  ...providerChecks,
  checkCommand(
    "Python Pillow",
    getPythonCommand(),
    ["-c", "import PIL; print(PIL.__version__)"],
    true,
    sanitizePythonRuntimeEnv()
  ),
  ...(options.requireImageGeneration
    ? [checkOpenAiCompatibleImageGenerationConfig(options.imageGenerationConfigFile, true)]
    : []),
  checkPath("auto-listing feishu images", "input/auto-listing/feishu-images"),
  checkPath("auto-listing main image work dir", "input/auto-listing/main-images"),
  checkPath("auto-listing titles", "input/auto-listing/titles"),
  checkPath("auto-listing qualifications", "input/auto-listing/qualifications"),
  ...checkLocalQwenModels(),
  checkAutoListingShopFolders(),
  checkAutoListingProductInfoSource(),
  ...checkAutoListingJobFiles()
  ];
}

function checkFeishuConfig(filePath: string): CheckResult {
  const resolved = path.resolve(filePath);
  try {
    loadFeishuBitableConfig(resolved);
    return { name: "Feishu config", ok: true, detail: `${resolved}; current field map valid` };
  } catch (error) {
    return {
      name: "Feishu config",
      ok: false,
      detail: error instanceof Error ? error.message : String(error)
    };
  }
}

function checkFeishuProductData(filePath: string): CheckResult {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    return { name: "Feishu product data", ok: false, detail: `missing: ${resolved}` };
  }
  try {
    const parsed = validateFeishuProductPayload(JSON.parse(fs.readFileSync(resolved, "utf8")));
    const invalidRecords = parsed.invalidRecords || [];
    const count = parsed.count || 0;
    if (invalidRecords.length > 0 || parsed.ok === false) {
      return {
        name: "Feishu product data",
        ok: false,
        detail: `${resolved}; count=${count}; invalidRecords=${invalidRecords.length}`
      };
    }
    return { name: "Feishu product data", ok: true, detail: `${resolved}; count=${count}` };
  } catch (error) {
    return {
      name: "Feishu product data",
      ok: false,
      detail: error instanceof Error ? error.message : String(error)
    };
  }
}

function feishuChecks(): CheckResult[] {
  return [
    checkFeishuConfig("input/feishu-bitable.config.json"),
    checkJson("input/feishu-bitable.config.example.json"),
    checkFeishuProductData("data/feishu/products.json")
  ];
}

const mode = parseMode(process.argv.slice(2));
const options = parseOptions(process.argv.slice(2));
const checks: CheckResult[] = [
  ...baseChecks(),
  ...(mode === "publish" || mode === "all" ? publishChecks() : []),
  ...(mode === "auto-listing" || mode === "all" ? autoListingChecks(options) : []),
  ...(mode === "feishu" || mode === "all" ? feishuChecks() : [])
];

console.log(`Doctor mode: ${mode}`);

for (const check of checks) {
  const optionalMissing =
    check.required === false && (check.detail.startsWith("missing:") || check.detail.startsWith("not available:"));
  const marker = check.ok ? (optionalMissing ? "WARN" : "OK") : "FAIL";
  console.log(`${marker} ${check.name}: ${check.detail}`);
}

const failed = checks.filter((check) => !check.ok);
if (failed.length) {
  process.exitCode = 1;
}
