import { MAIN_IMAGE_SINGLE_POSTER_PROMPT_CONTRACT } from "./main-image-collage-action.js";
import {
  MAIN_IMAGE_FIXED_PROMPT_CONTRACT,
  MAIN_IMAGE_SQUARE_PROMPT_CONTRACT
} from "./main-image-prompt-contract.js";

export const MAIN_IMAGE_VISUAL_DIRECTION_VERSION = "feishu-scene-and-copy-v1";

export function buildMainImageProductionPrompt(input: {
  basePromptText: string;
  hasFixedFrame: boolean;
  frameContract?: string;
}): string {
  return [
    MAIN_IMAGE_FIXED_PROMPT_CONTRACT,
    input.basePromptText.trim(),
    input.hasFixedFrame ? input.frameContract?.trim() : "",
    MAIN_IMAGE_SQUARE_PROMPT_CONTRACT,
    MAIN_IMAGE_SINGLE_POSTER_PROMPT_CONTRACT
  ].filter(Boolean).join("\n\n");
}
