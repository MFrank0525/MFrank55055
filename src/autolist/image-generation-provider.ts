export type ImageGenerationProvider = "asset-gateway" | "none";

export function resolveImageGenerationProvider(
  value: unknown,
  simulateOnly: boolean,
  context: string
): ImageGenerationProvider {
  if (value === "asset-gateway") {
    return value;
  }
  if (simulateOnly && value === "none") {
    return value;
  }
  throw new Error(
    `${context} image generation provider must be asset-gateway${simulateOnly ? " or none for simulation-only execution" : ""}.`
  );
}

export function requireOpenAiCompatibleImageProvider(value: unknown, context: string): "openai-compatible" {
  if (value !== "openai-compatible") {
    throw new Error(`${context} image generation provider must be openai-compatible.`);
  }
  return value;
}

export function requireAssetGatewayImageProvider(value: unknown, context: string): "asset-gateway" {
  if (value !== "asset-gateway") {
    throw new Error(`${context} image generation provider must be asset-gateway.`);
  }
  return value;
}
