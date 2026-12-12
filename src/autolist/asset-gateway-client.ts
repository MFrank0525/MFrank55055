import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFullyValidatedImageAtomic } from "../utils/image-integrity.js";

export type AssetGatewayConfig = {
  gatewayUrl: string;
  apiKey: string;
  profile: string;
  width: number;
  height: number;
  pollIntervalMs: number;
  maxPollMs: number;
};

type GatewayFile = { url?: unknown; name?: unknown };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function unquote(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function readGatewayEnvironment(file = path.join(os.homedir(), ".config", "bendishengtu", "gateway.env")): {
  gatewayUrl: string;
  apiKey: string;
} {
  const values: Record<string, string> = {};
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/);
      if (match) values[match[1]] = unquote(match[2]);
    }
  }
  const gatewayUrl = (process.env.ASSET_GATEWAY_URL || values.ASSET_GATEWAY_URL || "").replace(/\/+$/, "");
  const apiKey = process.env.ASSET_GATEWAY_KEY || values.ASSET_GATEWAY_KEY || "";
  if (!gatewayUrl) throw new Error(`缺少 ASSET_GATEWAY_URL；请配置 ${file}`);
  if (!apiKey) throw new Error(`缺少 ASSET_GATEWAY_KEY；请配置 ${file}`);
  const parsed = new URL(gatewayUrl);
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("ASSET_GATEWAY_URL 必须是无内嵌凭据的 http(s) 网关根地址");
  }
  return { gatewayUrl, apiKey };
}

export function readAssetGatewayConfig(configFile: string): AssetGatewayConfig {
  const resolved = path.resolve(configFile);
  if (!fs.existsSync(resolved)) throw new Error(`生图配置不存在: ${resolved}`);
  const parsed = JSON.parse(fs.readFileSync(resolved, "utf8")) as Record<string, unknown>;
  if (parsed.provider !== "asset-gateway") throw new Error(`生图 provider 必须是 asset-gateway: ${resolved}`);
  const env = readGatewayEnvironment(typeof parsed.gatewayEnvFile === "string" ? parsed.gatewayEnvFile.replace(/^~(?=\/)/, os.homedir()) : undefined);
  const positive = (name: string, fallback: number) => {
    const value = Number(parsed[name] ?? fallback);
    if (!Number.isFinite(value) || value <= 0) throw new Error(`生图配置 ${name} 必须是正数`);
    return value;
  };
  return {
    ...env,
    profile: typeof parsed.profile === "string" && parsed.profile.trim() ? parsed.profile.trim() : "fast",
    width: positive("width", 768),
    height: positive("height", 768),
    pollIntervalMs: positive("pollIntervalMs", 2000),
    maxPollMs: positive("maxPollMs", 30 * 60 * 1000)
  };
}

async function gatewayJson(config: AssetGatewayConfig, endpoint: string, init?: RequestInit): Promise<any> {
  const response = await fetch(`${config.gatewayUrl}${endpoint}`, {
    ...init,
    headers: { "X-API-Key": config.apiKey, ...init?.headers }
  });
  const raw = await response.text();
  let payload: any;
  try { payload = JSON.parse(raw); } catch { payload = { error: raw }; }
  if (!response.ok) throw new Error(`本地素材网关 HTTP ${response.status}: ${String(payload?.error || raw).slice(0, 500)}`);
  return payload;
}

export async function submitProductImageJob(options: {
  config: AssetGatewayConfig;
  prompt: string;
  referenceFile: string;
}): Promise<string> {
  if (!fs.existsSync(options.referenceFile)) throw new Error(`商品白底图不存在: ${options.referenceFile}`);
  const form = new FormData();
  form.set("job", JSON.stringify({
    kind: "image_to_image",
    mode: "product",
    profile: options.config.profile,
    prompt: options.prompt,
    width: options.config.width,
    height: options.config.height
  }));
  const bytes = fs.readFileSync(options.referenceFile);
  form.set("reference", new Blob([bytes]), path.basename(options.referenceFile));
  const payload = await gatewayJson(options.config, "/v1/jobs", { method: "POST", body: form });
  const id = payload?.id;
  if (id === undefined || id === null || !String(id).trim()) throw new Error("本地素材网关提交响应缺少 id");
  return String(id);
}

export async function waitAndDownloadProductImage(options: {
  config: AssetGatewayConfig;
  jobId: string;
  targetFile: string;
  onProgress?: (message: string) => void;
}): Promise<void> {
  const startedAt = Date.now();
  while (true) {
    const job = await gatewayJson(options.config, `/v1/jobs/${encodeURIComponent(options.jobId)}`);
    const status = String(job?.status || "").toLowerCase();
    options.onProgress?.(`本地素材网关任务 ${options.jobId} 状态 ${status || "unknown"}`);
    if (status === "succeeded") break;
    if (status === "failed" || status === "timed_out") {
      throw new Error(`本地素材网关任务 ${options.jobId} ${status}: ${String(job?.error || "unknown error")}`);
    }
    if (Date.now() - startedAt >= options.config.maxPollMs) {
      throw new Error(`本地素材网关任务 ${options.jobId} 轮询超时`);
    }
    await sleep(options.config.pollIntervalMs);
  }
  const results = await gatewayJson(options.config, `/v1/jobs/${encodeURIComponent(options.jobId)}/results`);
  const file = (Array.isArray(results?.files) ? results.files : []).find((item: GatewayFile) => typeof item?.url === "string") as GatewayFile | undefined;
  if (!file || typeof file.url !== "string") throw new Error(`本地素材网关任务 ${options.jobId} 未返回 files[].url`);
  const downloadUrl = new URL(file.url, `${options.config.gatewayUrl}/`).toString();
  const response = await fetch(downloadUrl, { headers: { "X-API-Key": options.config.apiKey } });
  if (!response.ok) throw new Error(`本地素材网关下载失败 HTTP ${response.status}`);
  writeFullyValidatedImageAtomic(options.targetFile, Buffer.from(await response.arrayBuffer()));
}

export async function generateProductImagesWithAssetGateway(options: {
  configFile: string;
  promptText: string;
  promptTextByImageIndex?: Record<number, string>;
  sourceImagePath: string;
  downloadDir: string;
  requestedImageIndexes: number[];
  onProgress?: (message: string) => void;
}): Promise<Array<{ file: string; submitId: string }>> {
  const config = readAssetGatewayConfig(options.configFile);
  fs.mkdirSync(options.downloadDir, { recursive: true });
  const results: Array<{ file: string; submitId: string }> = [];
  for (const imageIndex of options.requestedImageIndexes) {
    const prompt = options.promptTextByImageIndex?.[imageIndex] || options.promptText;
    const submitId = await submitProductImageJob({ config, prompt, referenceFile: options.sourceImagePath });
    const file = path.join(options.downloadDir, `image-${String(imageIndex).padStart(2, "0")}.png`);
    await waitAndDownloadProductImage({ config, jobId: submitId, targetFile: file, onProgress: options.onProgress });
    results.push({ file, submitId });
  }
  return results;
}
