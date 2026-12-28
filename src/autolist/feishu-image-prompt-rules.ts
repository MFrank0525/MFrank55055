import type { FeishuProductRecord } from "../feishu/types.js";
import {
  FIXED_AUTHENTICITY_COPY,
  formatSelectedMainImageCopy,
  parseMainImageCandidateText
} from "./selling-point-rules.js";

export const FEISHU_IMAGE_PROMPT_VERSION = "feishu-image-prompts-v1";
export const MAIN_IMAGE_PROMPT_COUNT = 20;
export const MAIN_IMAGES_PER_PROMPT = 1;

export interface FeishuImagePrompt {
  scenePrompt: string;
  sellingPointText: string;
}

type PromptSource = Pick<FeishuProductRecord,
  "mainImageSceneCandidateText" | "mainImageHeadlineCandidateText" |
  "mainImageSubtitleCandidateText" | "mainImageSellingPointCandidateText">;

function sceneCandidates(value: string): string[] {
  const scenes = new Map<string, string>();
  for (const line of value.split(/\r\n?|\n/u)) {
    const text = line.trim().replace(/^(?:\d+(?:[、)）]|[.．](?!\d))|[一二三四五六七八九十]+、)\s*/u, "").trim();
    const key = text.normalize("NFKC").replace(/\s+/gu, "");
    if (key && !scenes.has(key)) scenes.set(key, text);
  }
  return [...scenes.values()];
}

function copyCandidates(source: PromptSource) {
  return {
    headlines: parseMainImageCandidateText(source.mainImageHeadlineCandidateText),
    subtitles: parseMainImageCandidateText(source.mainImageSubtitleCandidateText),
    sellingPoints: parseMainImageCandidateText(source.mainImageSellingPointCandidateText)
      .filter((point) => point !== FIXED_AUTHENTICITY_COPY)
  };
}

export function validateFeishuImagePromptSource(source: PromptSource): string[] {
  const scenes = sceneCandidates(source.mainImageSceneCandidateText || "");
  const { headlines, subtitles, sellingPoints } = copyCandidates(source);
  const errors: string[] = [];
  if (scenes.length < MAIN_IMAGE_PROMPT_COUNT) {
    errors.push(`主图场景至少需要${MAIN_IMAGE_PROMPT_COUNT}份不同场景，当前${scenes.length}份`);
  }
  if (!headlines.length) errors.push("主图主标题至少需要1条候选");
  if (!subtitles.length) errors.push("主图副标题至少需要1条候选");
  if (sellingPoints.length < 5) errors.push(`主图卖点至少需要5条不同候选，当前${sellingPoints.length}条`);
  return errors;
}

function* setsOfFive(values: string[], start = 0, selected: string[] = []): Generator<string[]> {
  if (selected.length === 5) {
    yield selected;
    return;
  }
  for (let index = start; index <= values.length - (5 - selected.length); index += 1) {
    yield* setsOfFive(values, index + 1, [...selected, values[index]]);
  }
}

class CopyPool {
  private uses = new Map<string, number>();

  constructor(private values: string[]) {}

  leastUsedFirst(): string[] {
    return [...this.values].sort((left, right) => (this.uses.get(left) || 0) - (this.uses.get(right) || 0));
  }

  use(text: string): void {
    this.uses.set(text, (this.uses.get(text) || 0) + 1);
  }
}

export function buildFeishuImagePrompts(source: PromptSource): FeishuImagePrompt[] {
  const errors = validateFeishuImagePromptSource(source);
  if (errors.length) throw new Error(errors.join("；"));

  const candidates = copyCandidates(source);
  const headlines = new CopyPool(candidates.headlines);
  const subtitles = new CopyPool(candidates.subtitles);
  const sellingPoints = new CopyPool(candidates.sellingPoints);
  const usedCombinations = new Set<string>();

  function* combinations() {
    const points = sellingPoints.leastUsedFirst();
    for (const headline of headlines.leastUsedFirst()) {
      for (const subtitle of subtitles.leastUsedFirst()) {
        for (const selected of setsOfFive(points)) {
          yield { headline, subtitle, sellingPoints: selected };
        }
      }
    }
  }

  return sceneCandidates(source.mainImageSceneCandidateText).slice(0, MAIN_IMAGE_PROMPT_COUNT)
    .map((scenePrompt) => {
      let best = combinations().next().value;
      for (const candidate of combinations()) {
        const key = JSON.stringify([candidate.headline, candidate.subtitle, [...candidate.sellingPoints].sort()]);
        if (!usedCombinations.has(key)) {
          usedCombinations.add(key);
          best = candidate;
          break;
        }
      }
      if (!best) throw new Error("Missing Feishu main-image copy combination.");
      headlines.use(best.headline);
      subtitles.use(best.subtitle);
      best.sellingPoints.forEach((point) => sellingPoints.use(point));
      return { scenePrompt, sellingPointText: formatSelectedMainImageCopy(best) };
    });
}
