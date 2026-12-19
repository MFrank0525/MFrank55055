import { copyFit,type Index } from "./shop-study-rules.js";
import crypto from "node:crypto";
import { parseMainImageCandidateText, parseSelectedMainImageCopy, formatSelectedMainImageCopy, FIXED_AUTHENTICITY_COPY, type ParsedMainImageCopy } from "./selling-point-rules.js";

export { formatSelectedMainImageCopy, parseSelectedMainImageCopy, type ParsedMainImageCopy };

export interface MainImageCopyCandidateInput {
  headlineCandidateText: string;
  subtitleCandidateText: string;
  sellingPointCandidateText: string;
}

export interface MainImageCopyRecordHistory {
  candidateDigest: string;
  usedSelectionDigests: string[];
  lastSelectionText: string;
  cycle: number;
}

export interface RotatingMainImageCopySelection {
  candidateDigest: string;
  selectionDigest: string;
  sellingPointText: string;
  cycle: number;
  combinationCount: number;
}

function digest(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function normalizeCandidates(input: MainImageCopyCandidateInput): {
  headlines: string[];
  subtitles: string[];
  sellingPoints: string[];
} {
  const headlines = parseMainImageCandidateText(input.headlineCandidateText);
  const subtitles = parseMainImageCandidateText(input.subtitleCandidateText);
  const sellingPoints = parseMainImageCandidateText(input.sellingPointCandidateText)
    .filter((value) => value !== FIXED_AUTHENTICITY_COPY);
  if (!headlines.length && !subtitles.length && !sellingPoints.length) {
    return { headlines, subtitles, sellingPoints };
  }
  if (!headlines.length) throw new Error("主图主标题字段至少需要1个候选内容。");
  if (!subtitles.length) throw new Error("主图副标题字段至少需要1个候选内容。");
  if (sellingPoints.length < 5) {
    throw new Error(`主图卖点字段至少需要5个不同候选内容（固定文案“${FIXED_AUTHENTICITY_COPY}”不计入候选），当前只有${sellingPoints.length}个。`);
  }
  return { headlines, subtitles, sellingPoints };
}

function combinationsOfFive(values: string[]): string[][] {
  const output: string[][] = [];
  const visit = (start: number, selected: string[]): void => {
    if (selected.length === 5) {
      output.push(selected);
      return;
    }
    for (let index = start; index <= values.length - (5 - selected.length); index += 1) {
      visit(index + 1, [...selected, values[index]]);
    }
  };
  visit(0, []);
  return output;
}

export function buildMainImageCopyCandidateDigest(input: MainImageCopyCandidateInput): string {
  return digest(JSON.stringify(normalizeCandidates(input)));
}

export function digestSelectedMainImageCopy(value: string): string {
  const parsed = parseSelectedMainImageCopy(value);
  return digest(JSON.stringify({
    headline: parsed.headline,
    subtitle: parsed.subtitle,
    sellingPoints: [...parsed.sellingPoints].sort((left, right) => left.localeCompare(right, "zh-CN"))
  }));
}

export function countMainImageCopyCombinations(input: MainImageCopyCandidateInput): number {
  const normalized = normalizeCandidates(input);
  if (!normalized.headlines.length) return 0;
  return normalized.headlines.length * normalized.subtitles.length * combinationsOfFive(normalized.sellingPoints).length;
}

function differenceScore(candidate: ParsedMainImageCopy, previous: ParsedMainImageCopy | undefined): number {
  if (!previous) return 0;
  const differentSellingPoints = candidate.sellingPoints.filter((value) => !previous.sellingPoints.includes(value)).length;
  return (candidate.headline !== previous.headline ? 100 : 0) +
    (candidate.subtitle !== previous.subtitle ? 50 : 0) + differentSellingPoints * 10;
}

export function selectRotatingMainImageCopy(input: MainImageCopyCandidateInput & {
  recordId: string;
  study?: Index;
  product?: string;
  history?: MainImageCopyRecordHistory;
  additionalPreviouslyUsedSellingPointTexts?: string[];
}): RotatingMainImageCopySelection {
  const normalized = normalizeCandidates(input);
  if (!normalized.headlines.length) {
    return { candidateDigest: "", selectionDigest: "", sellingPointText: "", cycle: 0, combinationCount: 0 };
  }
  const candidateDigest = buildMainImageCopyCandidateDigest(input);
  const matchingHistory = input.history?.candidateDigest === candidateDigest ? input.history : undefined;
  const additionalTexts = input.additionalPreviouslyUsedSellingPointTexts || [];
  const additionalDigests = additionalTexts.flatMap((value) => {
    try {
      return [digestSelectedMainImageCopy(value)];
    } catch {
      return [];
    }
  });
  const used = new Set([...(matchingHistory?.usedSelectionDigests || []), ...additionalDigests]);
  const previousText = matchingHistory?.lastSelectionText || additionalTexts.at(-1) || "";
  let previous: ParsedMainImageCopy | undefined;
  try {
    previous = previousText ? parseSelectedMainImageCopy(previousText) : undefined;
  } catch {
    previous = undefined;
  }
  const combinations = combinationsOfFive(normalized.sellingPoints);
  const all = normalized.headlines.flatMap((headline) => normalized.subtitles.flatMap((subtitle) =>
    combinations.map((sellingPoints) => {
      const sellingPointText = formatSelectedMainImageCopy({ headline, subtitle, sellingPoints });
      return {
        sellingPointText,
        selectionDigest: digestSelectedMainImageCopy(sellingPointText),
        parsed: { headline, subtitle, sellingPoints },
        preference: copyFit(input.study,input.product||"",{headline,subtitle,points:sellingPoints}),
        order: digest(`${input.recordId}\n${candidateDigest}\n${sellingPointText}`)
      };
    })
  ));
  const exhausted = all.every((candidate) => used.has(candidate.selectionDigest));
  const available = exhausted ? all : all.filter((candidate) => !used.has(candidate.selectionDigest));
  available.sort((left, right) =>
    differenceScore(right.parsed, previous) - differenceScore(left.parsed, previous) ||
    right.preference - left.preference || left.order.localeCompare(right.order)
  );
  const selected = available[0];
  return {
    candidateDigest,
    selectionDigest: selected.selectionDigest,
    sellingPointText: selected.sellingPointText,
    cycle: exhausted ? (matchingHistory?.cycle || 1) + 1 : matchingHistory?.cycle || 1,
    combinationCount: all.length
  };
}
